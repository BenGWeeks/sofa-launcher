#!/usr/bin/env bash
# Update Sofa Launcher to a published release, by version number only.
#
#   sudo sofa-update 0.9.22
#
# Installed by scripts/setup-self-update.sh as /usr/local/sbin/sofa-update, with a sudoers rule
# that lets the TV user run this one command without a password, so releases can be deployed
# without an administrator at the keyboard. It takes nothing but a version number:
#
# - The .deb and SHA256SUMS come only from this repository's GitHub release for that version
#   (never a PR or branch build, never a file the caller supplies).
# - Only a newer version than the one installed: no downgrades, no reinstalls.
# - The install itself is the reviewed sofa-install (scripts/install-system.sh), which checks the
#   SHA256, the package name, the install path, the AppArmor profile and, when root's gh can,
#   the signed build provenance.
set -euo pipefail

die() { echo "sofa-update: $*" >&2; exit 1; }

repo=BenGWeeks/sofa-launcher
installer=/usr/local/sbin/sofa-install

[[ $EUID -eq 0 ]] || die "run with sudo"
[[ $# -eq 1 ]] || die "usage: sudo sofa-update <version>   (for example 0.9.22)"
version=$1
[[ $version =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,4}$ ]] || die "version must look like 0.9.22"
[[ -x $installer ]] || die "$installer is missing"

installed=$(dpkg-query -W -f='${Version}' sofa-launcher 2>/dev/null || true)
if [[ -n $installed ]] && ! dpkg --compare-versions "$version" gt "$installed"; then
  die "$version is not newer than the installed $installed. Refusing (no downgrades or reinstalls)."
fi

# One update at a time.
exec 9>/run/sofa-update.lock
flock -n 9 || die "another update is running"

tmp=$(mktemp -d /var/tmp/sofa-update.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
deb_name="sofa-launcher_${version}_amd64.deb"
base="https://github.com/$repo/releases/download/v$version"

fetch() { curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --max-time 600 --max-filesize 400000000 -o "$2" "$1"; }
echo "Downloading Sofa Launcher $version from the $repo release…"
fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || die "no release v$version (or no SHA256SUMS in it)"
fetch "$base/$deb_name" "$tmp/$deb_name" || die "the v$version release has no $deb_name"

sha=$(awk -v f="$deb_name" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")
[[ $sha =~ ^[0-9a-f]{64}$ ]] || die "SHA256SUMS has no checksum for $deb_name"

"$installer" "$tmp/$deb_name" "$sha"
