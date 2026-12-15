#!/bin/sh
# Dashboard power switch: prepare this Linux server (GNOME) for the announced shutdown.
#
# Run it ON THE SERVER as the user the dashboard logs in with over SSH (not as root):
#   sh install.sh
# It asks for your sudo password once.
#
# What it does:
#   1. Installs zenity (the desktop dialog) if it is missing.
#   2. sudoers rule /etc/sudoers.d/dashboard-shutdown: this user may run "shutdown -h now" and "wall"
#      (message to all terminals) without a password - nothing else. The rule file also notes whether
#      zenity was installed here, so uninstall.sh only removes what this script added.
# Afterwards: log in at the desktop (GNOME) with the SAME user and press "Test announcement" on the
# Switch sheet of the item in the dashboard.
set -eu

info() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Linux ] || fail "this is the Linux installer - download the macOS one for a Mac"
USER_NAME=$(id -un)
[ "$USER_NAME" != root ] || fail "run this as the dashboard's SSH user, not as root (it uses sudo itself)"
command -v sudo >/dev/null 2>&1 || fail "sudo is not installed"

find_bin() {
  for d in /usr/sbin /sbin /usr/bin /bin; do
    [ -x "$d/$1" ] && { echo "$d/$1"; return 0; }
  done
  return 1
}

SHUTDOWN_BIN=$(find_bin shutdown) || fail "shutdown not found"
WALL_BIN=$(find_bin wall) || fail "wall not found (package util-linux / bsdutils)"
VISUDO=$(find_bin visudo) || fail "visudo not found"
RULE=/etc/sudoers.d/dashboard-shutdown

# zenity was added by an earlier run of this script (keep the note when it is run again)
ZENITY_ADDED=
if sudo test -f "$RULE" && sudo grep -q '^# dashboard-installed: zenity$' "$RULE"; then ZENITY_ADDED=1; fi

# ── 1. zenity ───────────────────────────────────────────────────────────────────
info "Desktop dialog (zenity)"
if command -v zenity >/dev/null 2>&1; then
  echo "OK: zenity $(zenity --version 2>/dev/null || true)"
else
  if command -v apt-get >/dev/null 2>&1; then sudo apt-get install -y zenity
  elif command -v dnf >/dev/null 2>&1; then sudo dnf install -y zenity
  elif command -v zypper >/dev/null 2>&1; then sudo zypper --non-interactive install zenity
  elif command -v pacman >/dev/null 2>&1; then sudo pacman -S --noconfirm zenity
  else
    echo "WARNING: install zenity with your package manager - without it only terminals get the announcement"
  fi
  if command -v zenity >/dev/null 2>&1; then ZENITY_ADDED=1; fi
fi

# ── 2. sudoers rule ────────────────────────────────────────────────────────────
info "sudoers rule for $USER_NAME"
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
cat >"$TMP" <<EOF
# Dashboard power switch: shut down before the plug is switched off, announce it on all terminals
$USER_NAME ALL=(root) NOPASSWD: $SHUTDOWN_BIN -h now, $WALL_BIN ""
EOF
# read by uninstall.sh: zenity was not there before, remove it again
if [ -n "$ZENITY_ADDED" ]; then echo "# dashboard-installed: zenity" >>"$TMP"; fi
sudo "$VISUDO" -cf "$TMP" >/dev/null || fail "the sudoers rule did not validate"
sudo install -m 0440 -o root -g root "$TMP" "$RULE"
if ! sudo grep -Eq '^[@#]includedir[[:space:]]+/etc/sudoers.d' /etc/sudoers; then
  echo "WARNING: /etc/sudoers does not include /etc/sudoers.d - add '@includedir /etc/sudoers.d' with visudo"
fi
sudo -k
if sudo -n -l "$SHUTDOWN_BIN" -h now >/dev/null 2>&1; then
  echo "OK: $USER_NAME may run '$SHUTDOWN_BIN -h now' and '$WALL_BIN' without a password"
else
  fail "sudo still asks for a password for shutdown - check $RULE"
fi

# ── hints ───────────────────────────────────────────────────────────────────────
info "Done"
cat <<EOF
- The desktop dialog only works when you are logged in at the desktop as '$USER_NAME'
  (the dashboard's SSH user). Other users only get the message on their terminals.
- Terminal users cancel a shutdown with:  touch /tmp/dashboard-shutdown.cancel
- Now press "Test announcement" on the Switch sheet in the dashboard (nothing is shut down).
- To undo: download uninstall.sh from the same sheet and run  sh uninstall.sh
EOF
