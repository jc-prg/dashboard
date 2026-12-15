#!/bin/sh
# Dashboard power switch: prepare this Mac for the announced shutdown.
#
# Run it ON THE MAC as the user the dashboard logs in with over SSH (not as root):
#   sh install.sh
# It asks for your password once (sudo).
#
# What it does:
#   1. sudoers rule /etc/sudoers.d/dashboard-shutdown: this user may run "shutdown -h now" and "wall"
#      (message to all terminals) without a password - nothing else. If /private/etc/sudoers.d did not
#      exist, the rule file notes that, so uninstall.sh removes the directory again.
#   2. Explains the one-time permission for the dialog (Automation: sshd-keygen-wrapper -> System Events).
set -eu

info() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || fail "this is the macOS installer - download the Linux one for Linux"
USER_NAME=$(id -un)
[ "$USER_NAME" != root ] || fail "run this as the dashboard's SSH user, not as root (it uses sudo itself)"

DIR=/private/etc/sudoers.d
RULE=$DIR/dashboard-shutdown

# ── 1. sudoers rule ────────────────────────────────────────────────────────────
info "sudoers rule for $USER_NAME"
# the directory was created by this script (now or by an earlier run)
DIR_ADDED=
if [ ! -d "$DIR" ]; then DIR_ADDED=1
elif sudo test -f "$RULE" && sudo grep -q "^# dashboard-created: $DIR\$" "$RULE"; then DIR_ADDED=1
fi
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
cat >"$TMP" <<EOF
# Dashboard power switch: shut down before the plug is switched off, announce it on all terminals
$USER_NAME ALL=(root) NOPASSWD: /sbin/shutdown -h now, /usr/bin/wall ""
EOF
# read by uninstall.sh: the directory did not exist before, remove it again when it is empty
if [ -n "$DIR_ADDED" ]; then echo "# dashboard-created: $DIR" >>"$TMP"; fi
sudo /usr/sbin/visudo -cf "$TMP" >/dev/null || fail "the sudoers rule did not validate"
sudo mkdir -p "$DIR"
sudo install -m 0440 -o root -g wheel "$TMP" "$RULE"
if ! sudo grep -Eq '^[#@]includedir[[:space:]]+/private/etc/sudoers.d' /private/etc/sudoers; then
  echo "WARNING: /etc/sudoers does not include /private/etc/sudoers.d - add '#includedir /private/etc/sudoers.d' with visudo"
fi
sudo -k
if sudo -n -l /sbin/shutdown -h now >/dev/null 2>&1; then
  echo "OK: $USER_NAME may run '/sbin/shutdown -h now' and '/usr/bin/wall' without a password"
else
  fail "sudo still asks for a password for shutdown - check $RULE"
fi

# ── 2. Remote Login and dialog permission ───────────────────────────────────────
info "Desktop dialog"
if sudo systemsetup -getremotelogin 2>/dev/null | grep -qi ': on'; then
  echo "OK: Remote Login (SSH) is on"
else
  echo "Remote Login: turn it on in System Settings > General > Sharing (or check that SSH works)"
fi
cat <<EOF
The dialog is shown by "System Events" on behalf of SSH. macOS asks once for permission:
  1. Log in at the Mac's desktop as '$USER_NAME' (the dashboard's SSH user).
  2. Press "Test announcement" on the Switch sheet in the dashboard (nothing is shut down).
  3. On the Mac, allow "sshd-keygen-wrapper wants to control System Events".
     It is listed afterwards in System Settings > Privacy & Security > Automation.
If you pressed "Don't Allow" or no prompt appears, reset the decision and test again:
  tccutil reset AppleEvents
EOF

info "Done"
cat <<EOF
- Other users logged in at the desktop do not get the dialog, only terminals get the message.
- Terminal users cancel a shutdown with:  touch /tmp/dashboard-shutdown.cancel
- To undo: download uninstall.sh from the same sheet and run  sh uninstall.sh
EOF
