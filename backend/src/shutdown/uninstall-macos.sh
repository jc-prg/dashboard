#!/bin/sh
# Dashboard power switch: undo install.sh on this Mac (announced shutdown).
#
# Run it ON THE MAC as the user the dashboard logs in with over SSH (not as root):
#   sh uninstall.sh
# It asks for your password once (sudo).
#
# What it does:
#   1. Removes the sudoers rule /etc/sudoers.d/dashboard-shutdown, the directory /private/etc/sudoers.d
#      if install.sh created it and it is empty now, and a leftover /tmp/dashboard-shutdown.cancel.
#   2. Explains how to withdraw the dialog permission (Automation: sshd-keygen-wrapper -> System Events);
#      that is a decision in System Settings and is not changed by a script.
# Afterwards the dashboard still shuts the Mac down before switching the plug off, but without the
# announcement: sudo asks for a password, so the shutdown fails and the power stays on unless the SSH
# user may shut down otherwise.
set -eu

info() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || fail "this is the macOS uninstaller - download the Linux one for Linux"
USER_NAME=$(id -un)
[ "$USER_NAME" != root ] || fail "run this as the dashboard's SSH user, not as root (it uses sudo itself)"

DIR=/private/etc/sudoers.d
RULE=$DIR/dashboard-shutdown
CANCEL_FILE=/tmp/dashboard-shutdown.cancel

# ── 1. sudoers rule ────────────────────────────────────────────────────────────
info "sudoers rule for $USER_NAME"
if sudo test -f "$RULE"; then
  DIR_ADDED=
  if sudo grep -q "^# dashboard-created: $DIR\$" "$RULE"; then DIR_ADDED=1; fi
  sudo rm -f "$RULE"
  echo "Removed: $RULE"
  if [ -n "$DIR_ADDED" ]; then
    if sudo rmdir "$DIR" 2>/dev/null; then echo "Removed: $DIR (created by install.sh)"
    else echo "Kept: $DIR (created by install.sh, but it holds other files now)"
    fi
  fi
else
  echo "OK: $RULE does not exist"
fi
sudo rm -f "$CANCEL_FILE"
sudo -k
if sudo -n -l /sbin/shutdown -h now >/dev/null 2>&1; then
  echo "NOTE: $USER_NAME may still run shutdown without a password - granted by another sudoers rule, not by install.sh"
else
  echo "OK: $USER_NAME needs a password again for shutdown"
fi

# ── 2. dialog permission ────────────────────────────────────────────────────────
info "Desktop dialog permission"
cat <<EOF
If you allowed "sshd-keygen-wrapper wants to control System Events", withdraw it at the Mac's desktop
as '$USER_NAME': System Settings > Privacy & Security > Automation > sshd-keygen-wrapper > turn off
"System Events". (tccutil reset AppleEvents would also reset that decision, but for ALL apps.)
Remote Login (SSH) was not changed by install.sh and stays as it is.
EOF

info "Done"
cat <<EOF
- The dashboard's announced shutdown no longer works on this Mac. Switching the plug off from the
  dashboard fails (power stays on) until shutdown is allowed again, e.g. by running install.sh.
EOF
