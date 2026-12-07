#!/usr/bin/env bash
# One-off, by an administrator: let the TV user deploy published Sofa releases without a password.
#
#   sudo scripts/setup-self-update.sh <tv-user>        # the TV session's user
#   sudo scripts/setup-self-update.sh --remove         # undo
#
# Installs, root-owned:
#   /usr/local/sbin/sofa-install   (scripts/install-system.sh: the reviewed installer, updated)
#   /usr/local/sbin/sofa-update    (scripts/update-system.sh: a release by version number only)
#   /etc/sudoers.d/sofa-update     (<tv-user> may run sofa-update, and nothing else, without a password)
#
# Trade-off: a release built by BenGWeeks/sofa-launcher's release workflow can then be installed on
# this PC without an administrator. sofa-update requires the workflow's signed build provenance,
# so root's GitHub CLI must be signed in (sudo gh auth login); without it, updates are refused.
# See README "Deploying releases without an administrator".
set -euo pipefail

die() { echo "setup-self-update: $*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "run with sudo"
[[ $# -eq 1 ]] || die "usage: sudo $0 <tv-user> | --remove"

rule=/etc/sudoers.d/sofa-update
if [[ $1 == --remove ]]; then
  rm -f -- "$rule" /usr/local/sbin/sofa-update
  echo "Removed $rule and /usr/local/sbin/sofa-update (sofa-install is kept)."
  exit 0
fi

user=$1
[[ $user =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || die "not a user name: $user"
id -u -- "$user" >/dev/null 2>&1 || die "no such user: $user"
[[ $(id -u -- "$user") -ne 0 ]] || die "refusing to set this up for root"

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
for f in install-system.sh update-system.sh; do [[ -f $here/$f ]] || die "missing $here/$f"; done

install -o root -g root -m 0755 -- "$here/install-system.sh" /usr/local/sbin/sofa-install
install -o root -g root -m 0755 -- "$here/update-system.sh" /usr/local/sbin/sofa-update

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
printf '# Installed by sofa-launcher scripts/setup-self-update.sh: %s may deploy published Sofa releases.\n%s ALL=(root) NOPASSWD: /usr/local/sbin/sofa-update\n' "$user" "$user" > "$tmp"
visudo -cqf "$tmp" || die "the sudoers rule failed visudo's check; nothing changed in /etc/sudoers.d"
install -o root -g root -m 0440 -- "$tmp" "$rule"

echo "Done. $user can now run: sudo sofa-update <version>"
if ! env -u GH_CONFIG_DIR -u XDG_CONFIG_HOME HOME=/root gh auth status >/dev/null 2>&1; then
  echo "NOTE: root's GitHub CLI isn't signed in, and sofa-update requires the signed build provenance."
  echo "      Sign it in once (a read-only token is enough):  sudo gh auth login"
fi
