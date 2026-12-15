#!/bin/sh
# Announced shutdown of the dashboard's power switch (Linux with GNOME, macOS).
# Sent over SSH and run as `sh -s -- <seconds> [test]`; never installed on the server.
#
# - Nobody logged in (no terminal, no desktop session) -> shut down right away.
# - Otherwise: message to all terminals (wall) and, if the SSH user is also logged in at the desktop,
#   a dialog there (GNOME: zenity, macOS: System Events) with "Cancel shutdown" / "Shut down now".
#   Terminal users cancel with: touch /tmp/dashboard-shutdown.cancel
# - "test" as second argument: the same announcement, but it never shuts down.
#
# Status lines on stdout: "users: …", "gui: …", "console: …", "result: …".
# Exit codes: 0 shutdown started (test: finished), 3 cancelled, anything else = error.
# Everything is inside functions, so the shell has read the whole script before anything runs
# (stdin is the script itself); child processes get </dev/null.

CANCEL_FILE=${DASHBOARD_CANCEL_FILE:-/tmp/dashboard-shutdown.cancel}

say() { printf '%s\n' "$*"; }

now() { date +%s; }

minutes_text() {
  m=$(( ($1 + 59) / 60 ))
  if [ "$m" -le 1 ]; then echo "1 minute"; else echo "$m minutes"; fi
}

# Message to every terminal; root wall (sudoers rule from install.sh) reaches all of them
broadcast() {
  if printf '%s\n' "$1" | sudo -n wall >/dev/null 2>&1; then return 0; fi
  printf '%s\n' "$1" | wall >/dev/null 2>&1
}

# ── who is logged in ─────────────────────────────────────────────────────────────

# Linux: "<id> <type> <uid> <tty>" of interactive sessions (desktop or terminal). Our own SSH exec
# session has no tty and is no desktop session, so it is not listed.
linux_sessions() {
  command -v loginctl >/dev/null 2>&1 || return 1
  loginctl list-sessions --no-legend 2>/dev/null </dev/null | while read -r sid _rest; do
    [ -n "$sid" ] || continue
    props=$(loginctl show-session "$sid" -p Class -p Type -p User -p TTY -p State 2>/dev/null </dev/null)
    class=$(printf '%s\n' "$props" | sed -n 's/^Class=//p')
    stype=$(printf '%s\n' "$props" | sed -n 's/^Type=//p')
    suid=$(printf '%s\n' "$props" | sed -n 's/^User=//p')
    stty=$(printf '%s\n' "$props" | sed -n 's/^TTY=//p')
    state=$(printf '%s\n' "$props" | sed -n 's/^State=//p')
    [ "$class" = user ] || continue
    [ "$state" = closing ] && continue
    case $stype in
      x11|wayland) say "$sid $stype $suid ${stty:--}" ;;
      *) [ -n "$stty" ] && say "$sid $stype $suid $stty" ;;
    esac
  done
}

someone_logged_in() {
  if [ "$OS" = Linux ] && command -v loginctl >/dev/null 2>&1; then
    [ -n "$(linux_sessions)" ] && return 0
  fi
  [ -n "$(who 2>/dev/null </dev/null)" ]
}

# ── desktop dialog ───────────────────────────────────────────────────────────────

DLG_PID=
DLG_OUT=
DLG_ERR=
DLG_RC=
DLG_START=
DIALOG=0

# Runs the dialog command in the background; its exit code lands in $DLG_RC when it is closed
run_dialog() {
  (
    "$@" >"$DLG_OUT" 2>"$DLG_ERR" </dev/null &
    echo $! >"$DLG_RC.pid"
    wait $!
    echo $? >"$DLG_RC.tmp" && mv "$DLG_RC.tmp" "$DLG_RC"
  ) </dev/null >/dev/null 2>&1 &
  i=0
  while [ ! -s "$DLG_RC.pid" ] && [ $i -lt 20 ]; do sleep 0.1 2>/dev/null || sleep 1; i=$((i + 1)); done
  DLG_PID=$(cat "$DLG_RC.pid" 2>/dev/null)
  DIALOG=1
}

dialog_done() { [ -s "$DLG_RC" ]; }

# GNOME: environment of the SSH user's own desktop session (Wayland or X11)
linux_gui_env() {
  uid=$(id -u)
  line=$(linux_sessions | awk -v u="$uid" '$3 == u && ($2 == "wayland" || $2 == "x11") { print; exit }')
  if [ -z "$line" ]; then
    other=$(linux_sessions | awk '$2 == "wayland" || $2 == "x11" { print $3; exit }')
    if [ -n "$other" ]; then
      say "gui: desktop session of another user ($(id -un "$other" 2>/dev/null || echo "uid $other")), terminals only"
    else
      say "gui: no desktop session"
    fi
    return 1
  fi
  sid=$(echo "$line" | awk '{ print $1 }')
  stype=$(echo "$line" | awk '{ print $2 }')
  export XDG_RUNTIME_DIR="/run/user/$uid"
  export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
  unset DISPLAY WAYLAND_DISPLAY
  if [ "$stype" = wayland ]; then
    for s in "$XDG_RUNTIME_DIR"/wayland-*; do
      case $s in *.lock) continue ;; esac
      [ -S "$s" ] && { export WAYLAND_DISPLAY="${s##*/}"; break; }
    done
    if [ -z "${WAYLAND_DISPLAY:-}" ]; then say "gui: no Wayland socket in $XDG_RUNTIME_DIR, terminals only"; return 1; fi
    export GDK_BACKEND=wayland
  else
    disp=$(loginctl show-session "$sid" -p Display --value 2>/dev/null </dev/null)
    export DISPLAY="${disp:-:0}"
    for a in "$XDG_RUNTIME_DIR/gdm/Xauthority" "$HOME/.Xauthority"; do
      [ -r "$a" ] && { export XAUTHORITY="$a"; break; }
    done
    export GDK_BACKEND=x11
  fi
  return 0
}

# Clock time (HH:MM:SS) in $1 seconds; empty if date cannot tell (GNU date -d, BSD/macOS date -r)
clock_in() {
  t=$(( $(now) + $1 ))
  if [ "$OS" = Darwin ]; then date -r "$t" +%H:%M:%S 2>/dev/null
  else date -d "@$t" +%H:%M:%S 2>/dev/null
  fi
}

# $1 seconds; $2 = clock time of the shutdown (HH:MM:SS), shown instead of the duration
dialog_text() {
  if [ "$TEST" = 1 ]; then
    if [ -n "${2:-}" ]; then
      echo "TEST of the shutdown announcement - this computer will NOT be shut down. In a real shutdown it would be switched off by the dashboard at $2."
    else
      echo "TEST of the shutdown announcement - this computer will NOT be shut down. In a real shutdown it would be switched off by the dashboard in $(minutes_text "$1")."
    fi
  elif [ -n "${2:-}" ]; then
    echo "This computer will be shut down at $2 and then switched off by the dashboard. Save your work or cancel the shutdown."
  else
    echo "This computer will be shut down in $(minutes_text "$1") and then switched off by the dashboard. Save your work or cancel the shutdown."
  fi
}

start_dialog() {
  DLG_OUT=$(mktemp) DLG_ERR=$(mktemp) DLG_RC=$(mktemp)
  rm -f "$DLG_RC"
  DLG_START=$(now)
  # the dialogs cannot update their text, so they name the clock time of the shutdown
  at=$(clock_in "$1")
  if [ "$OS" = Darwin ]; then
    console_user=$(stat -f %Su /dev/console 2>/dev/null)
    if [ -z "$console_user" ] || [ "$console_user" = root ] || [ "$console_user" = loginwindow ]; then
      say "gui: nobody logged in at the desktop"; return 1
    fi
    if [ "$console_user" != "$(id -un)" ]; then
      say "gui: desktop belongs to another user ($console_user), terminals only"; return 1
    fi
    run_dialog osascript \
      -e 'on run argv' \
      -e 'tell application "System Events"' \
      -e 'activate' \
      -e 'display dialog (item 1 of argv) with title "Dashboard" buttons {"Cancel shutdown", "Shut down now"} default button "Cancel shutdown" with icon caution giving up after (item 2 of argv as integer)' \
      -e 'end tell' \
      -e 'end run' \
      "$(dialog_text "$1" "$at")" "$1"
    say "gui: dialog shown ($console_user)"
    return 0
  fi
  linux_gui_env || return 1
  if ! command -v zenity >/dev/null 2>&1; then say "gui: zenity not installed, terminals only"; return 1; fi
  run_dialog zenity --question --title="Dashboard" --text="$(dialog_text "$1" "$at")" --switch \
    --extra-button="Cancel shutdown" --extra-button="Shut down now" \
    --timeout="$1"
  say "gui: dialog shown ($(id -un), $( [ -n "${WAYLAND_DISPLAY:-}" ] && echo wayland || echo x11 ))"
  return 0
}

# The dialog has exited: cancel | now | timeout | failed:<reason>
dialog_result() {
  rc=$(cat "$DLG_RC" 2>/dev/null)
  out=$(cat "$DLG_OUT" 2>/dev/null)
  err=$(tr '\n' ' ' <"$DLG_ERR" 2>/dev/null | cut -c1-200)
  if [ "$OS" = Darwin ]; then
    case $out in
      *"gave up:true"*) echo timeout ;;
      *"Shut down now"*) echo now ;;
      *"Cancel shutdown"*) echo cancel ;;
      *)
        case $err in
          *-1743*) echo "failed:not allowed to control System Events (Automation permission for sshd-keygen-wrapper missing)" ;;
          *-1713*) echo "failed:no user interaction allowed" ;;
          *-128*) echo cancel ;;
          *) echo "failed:${err:-osascript exit $rc}" ;;
        esac ;;
    esac
    return
  fi
  case $out in
    *"Shut down now"*) echo now; return ;;
    *"Cancel shutdown"*) echo cancel; return ;;
  esac
  if [ "$rc" = 5 ]; then echo timeout; return; fi
  # Closed window = cancel, but an immediate exit with an error message means it never showed up
  if [ "$rc" != 1 ] || { [ -n "$err" ] && [ $(( $(now) - DLG_START )) -lt 3 ]; }; then
    echo "failed:${err:-zenity exit $rc}"
  else
    echo cancel
  fi
}

close_dialog() {
  [ "$DIALOG" = 1 ] || return 0
  DIALOG=0
  [ -n "$DLG_PID" ] && kill "$DLG_PID" 2>/dev/null
  # On macOS System Events keeps showing the dialog after osascript is gone
  if [ "$OS" = Darwin ]; then osascript -e 'tell application "System Events" to quit' >/dev/null 2>&1 </dev/null; fi
  DLG_PID=
}

cleanup() {
  close_dialog
  rm -f "$DLG_OUT" "$DLG_ERR" "$DLG_RC" "$DLG_RC.pid" "$MARKER" 2>/dev/null
}

shutdown_now() {
  say "result: shutdown"
  sudo -n shutdown -h now </dev/null
}

main() {
  OS=$(uname -s)
  SECS=$1
  TEST=0
  [ "${2:-}" = test ] && TEST=1
  case $SECS in ''|*[!0-9]*) SECS=60 ;; esac

  if ! someone_logged_in; then
    say "users: none"
    if [ "$TEST" = 1 ]; then say "result: test-done"; return 0; fi
    shutdown_now
    return $?
  fi
  say "users: $( (who 2>/dev/null </dev/null | awk '{ print $1 }' | sort -u | tr '\n' ' ') )"

  MARKER=$(mktemp)
  trap cleanup EXIT
  trap 'exit 1' INT TERM HUP

  prefix="Dashboard:"
  [ "$TEST" = 1 ] && prefix="Dashboard (TEST, no shutdown):"
  if broadcast "$prefix this computer will be shut down in $(minutes_text "$SECS") and then switched off. Cancel with: touch $CANCEL_FILE"; then
    say "console: announced"
  else
    say "console: wall failed"
  fi

  # A cancel file left from earlier does not count (removed if it is ours, otherwise it must get newer)
  stale=0
  rm -f "$CANCEL_FILE" 2>/dev/null
  [ -e "$CANCEL_FILE" ] && stale=1

  start_dialog "$SECS"

  end=$(( $(now) + SECS ))
  next_note=$(( SECS - 60 ))
  decision=timeout
  while [ "$(now)" -lt "$end" ]; do
    if [ -e "$CANCEL_FILE" ] && { [ "$stale" = 0 ] || [ "$CANCEL_FILE" -nt "$MARKER" ]; }; then decision=cancel-console; break; fi
    if [ "$DIALOG" = 1 ] && dialog_done; then
      r=$(dialog_result)
      DIALOG=0
      case $r in
        cancel) decision=cancel-gui; break ;;
        now) decision=now; break ;;
        timeout) ;;
        failed:*) say "gui: ${r#failed:}" ;;
      esac
    fi
    left=$(( end - $(now) ))
    if [ "$next_note" -gt 0 ] && [ "$left" -le "$next_note" ]; then
      broadcast "$prefix shutdown in $(minutes_text "$left"). Cancel with: touch $CANCEL_FILE" || true
      next_note=$(( next_note - 60 ))
    fi
    sleep 1
  done
  close_dialog

  case $decision in
    cancel-*)
      by=terminal
      [ "$decision" = cancel-gui ] && by=desktop
      broadcast "Dashboard: shutdown cancelled ($by)." || true
      say "result: cancelled ($by)"
      return 3 ;;
  esac
  if [ "$TEST" = 1 ]; then
    broadcast "Dashboard: test finished, no shutdown." || true
    say "result: test-done ($decision)"
    return 0
  fi
  broadcast "Dashboard: shutting down now." || true
  shutdown_now
}

main "$@"
exit $?
