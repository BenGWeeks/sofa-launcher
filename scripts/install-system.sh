#!/usr/bin/env bash
# Install or update Sofa Launcher system-wide. Run by an administrator (needs sudo).
#
#   sudo ./install-system.sh sofa-launcher_<ver>_amd64.deb <expected-sha256>
#
# The expected SHA256 comes from the release's SHA256SUMS (or the PR/build log),
# obtained separately from the .deb, so a tampered file is refused.
#
# It also checks the .deb's signed build-provenance attestation (made by the release
# workflow; see README "Releasing") when root has a GitHub CLI with `gh attestation`
# (2.49 or later) that is signed in (`sudo gh auth login`, or GH_TOKEN). Without that it
# warns and relies on the SHA256 alone, unless SOFA_REQUIRE_ATTESTATION=1:
#
#   sudo SOFA_REQUIRE_ATTESTATION=1 ./install-system.sh <deb> <sha256>
# Installs to /opt/sofa-launcher with an AppArmor profile for that root-owned
# path (Electron's OS sandbox; see spikes/s1-sandbox). Never use --no-sandbox.
set -euo pipefail

die() { echo "install-system: $*" >&2; exit 1; }

repo=BenGWeeks/sofa-launcher
workflow=$repo/.github/workflows/release.yml

# Root's own gh settings (/root), never the invoking user's, which that user could change.
root_gh() { env -u GH_CONFIG_DIR -u XDG_CONFIG_HOME HOME=/root gh "$@"; }

# Verify the signed build provenance: the .deb was built by this repository's release workflow.
verify_attestation() {
  local reason
  if ! command -v gh >/dev/null 2>&1; then
    reason="the GitHub CLI (gh) isn't installed"
  elif ! root_gh attestation --help >/dev/null 2>&1; then
    reason="this gh ($(root_gh --version | head -n 1)) has no 'gh attestation'; it needs version 2.49 or later"
  elif ! root_gh auth status >/dev/null 2>&1; then
    reason="gh isn't signed in for root (run: sudo gh auth login)"
  else
    echo "Checking build provenance with gh attestation verify…"
    root_gh attestation verify "$deb" --repo "$repo" --signer-workflow "$workflow" >&2 ||
      die "build-provenance attestation check FAILED: this .deb wasn't built by $workflow. Refusing to install."
    echo "Build provenance verified ($workflow)."
    return 0
  fi
  if [[ ${SOFA_REQUIRE_ATTESTATION:-0} == 1 ]]; then
    die "SOFA_REQUIRE_ATTESTATION=1, but the attestation can't be checked: $reason. Refusing to install."
  fi
  echo "WARNING: build provenance NOT checked: $reason." >&2
  echo "WARNING: continuing on the SHA256 check alone. See README \"Install\" to enable the check." >&2
}

[[ $EUID -eq 0 ]] || die "run with sudo"
[[ $# -eq 2 ]] || die "usage: sudo $0 <path/to/sofa-launcher_VER_amd64.deb> <sha256>"
deb=$1
expected=${2,,}
[[ -f $deb ]] || die "no such file: $deb"
[[ $expected =~ ^[0-9a-f]{64}$ ]] || die "second argument must be a 64-character SHA256"

# Work on a root-owned copy so the file can't be swapped between check and install (TOCTOU).
tmp=$(mktemp -d /var/tmp/sofa-install.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
cp -- "$deb" "$tmp/pkg.deb"
chmod 644 "$tmp/pkg.deb"
deb=$tmp/pkg.deb

actual=$(sha256sum -- "$deb" | cut -d' ' -f1)
[[ $actual == "$expected" ]] || die "SHA256 mismatch: expected $expected, got $actual. Refusing to install."
verify_attestation

pkg=$(dpkg-deb --field "$deb" Package)
ver=$(dpkg-deb --field "$deb" Version)
[[ $pkg == sofa-launcher ]] || die "unexpected package name: $pkg"
contents=$(dpkg-deb --contents "$deb" | awk '{print $6}')
grep -qx './opt/sofa-launcher/sofa-launcher' <<<"$contents" || die "package doesn't install to /opt/sofa-launcher"
grep -qx './opt/sofa-launcher/resources/apparmor-profile' <<<"$contents" || die "package has no AppArmor profile"

echo "Installing $pkg $ver (SHA256 verified)…"
apt-get install -y --no-install-recommends "$deb"

if [[ ! -f /etc/apparmor.d/sofa-launcher ]]; then
  apt-get remove -y sofa-launcher || true
  die "AppArmor profile missing after install; removed the package again"
fi
echo
echo "Installed $pkg $ver to /opt/sofa-launcher."
echo "Now, as the TV user in the TV session, check the sandbox:"
echo "    sofa-launcher --self-check     # must print \"ok\": true"
