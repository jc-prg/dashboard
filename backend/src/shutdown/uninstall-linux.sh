#!/bin/sh
# Dashboard power switch: undo install.sh on this Linux server (announced shutdown).
#
# Run it ON THE SERVER as the user the dashboard logs in with over SSH (not as root):
#   sh uninstall.sh
# It asks for your sudo password once.
#
# What it does:
#   1. Removes zenity again - only if install.sh installed it (noted in the sudoers rule file).
#      The package manager shows what it removes and asks before doing so.
#   2. Removes the sudoers rule /etc/sudoers.d/dashboard-shutdown and a leftover
#      /tmp/dashboard-shutdown.cancel.
# Afterwards the dashboard still shuts the server down before switching the plug off, but without the
# announcement: no dialog, and sudo asks for a password, so the shutdown fails and the power stays on
# unless the SSH user may shut down otherwise.
set -eu

info() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Linux ] || fail "this is the Linux uninstaller - download the macOS one for a Mac"
USER_NAME=$(id -un)
[ "$USER_NAME" != root ] || fail "run this as the dashboard's SSH user, not as root (it uses sudo itself)"
command -v sudo >/dev/null 2>&1 || fail "sudo is not installed"

RULE=/etc/sudoers.d/dashboard-shutdown
CANCEL_FILE=/tmp/dashboard-shutdown.cancel

HAVE_RULE=
ZENITY_ADDED=
if sudo test -f "$RULE"; then
  HAVE_RULE=1
  if sudo grep -q '^# dashboard-installed: zenity$' "$RULE"; then ZENITY_ADDED=1; fi
fi

# ── 1. zenity ───────────────────────────────────────────────────────────────────
info "Desktop dialog (zenity)"
if [ -z "$ZENITY_ADDED" ]; then
  echo "Kept: zenity was not installed by install.sh (or is unknown to it)"
elif ! command -v zenity >/dev/null 2>&1; then
  echo "OK: zenity is not installed any more"
else
  # no -y: the package manager lists what it removes (also packages that need zenity) and asks
  if command -v apt-get >/dev/null 2>&1; then sudo apt-get remove zenity || echo "WARNING: zenity was not removed"
  elif command -v dnf >/dev/null 2>&1; then sudo dnf remove zenity || echo "WARNING: zenity was not removed"
  elif command -v zypper >/dev/null 2>&1; then sudo zypper remove zenity || echo "WARNING: zenity was not removed"
  elif command -v pacman >/dev/null 2>&1; then sudo pacman -R zenity || echo "WARNING: zenity was not removed"
  else
    echo "WARNING: remove zenity with your package manager (install.sh installed it)"
  fi
fi

# ── 2. sudoers rule ────────────────────────────────────────────────────────────
info "sudoers rule for $USER_NAME"
if [ -n "$HAVE_RULE" ]; then
  sudo rm -f "$RULE"
  echo "Removed: $RULE"
else
  echo "OK: $RULE does not exist"
fi
sudo rm -f "$CANCEL_FILE"
sudo -k
if sudo -n -l shutdown -h now >/dev/null 2>&1; then
  echo "NOTE: $USER_NAME may still run shutdown without a password - granted by another sudoers rule, not by install.sh"
else
  echo "OK: $USER_NAME needs a password again for shutdown"
fi

info "Done"
cat <<EOF
- The dashboard's announced shutdown no longer works on this server. Switching the plug off from the
  dashboard fails (power stays on) until shutdown is allowed again, e.g. by running install.sh.
EOF
