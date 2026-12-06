#!/usr/bin/env bash
# Install (or remove) the Sofa login screen: an SDDM greeter theme that matches Sofa Launcher
# and works with the TV remote. Run by an administrator from a checkout of this repository.
#
#   sudo ./scripts/install-sddm-theme.sh [--background NAME] [--appearance knowall|nodie]
#                                        [--hide-users user1,user2]
#   sudo ./scripts/install-sddm-theme.sh --remove
#
#   --background   one of Sofa's picture backdrops (default: smoke-left)
#   --appearance   focus colour: knowall (lime, default) or nodie (orange)
#   --hide-users   accounts to leave off the login screen, such as admin or service accounts.
#                  They can still sign in with "Someone else".
#
# It copies the theme to /usr/share/sddm/themes/sofa and selects it in
# /etc/sddm.conf.d/zz-sofa-theme.conf ("zz-" so it is read after the distro's kde_settings.conf).
# It never turns on automatic login. The change shows the next time the login screen appears.
set -euo pipefail

die() { echo "install-sddm-theme: $*" >&2; exit 1; }

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
src=$repo/sddm-theme/sofa
pictures=$repo/src/renderer/src/assets/backgrounds
dest=/usr/share/sddm/themes/sofa
conf=/etc/sddm.conf.d/zz-sofa-theme.conf

background=smoke-left
appearance=knowall
hide_users=
remove=false

while [[ $# -gt 0 ]]; do
  case $1 in
    --background) [[ $# -ge 2 ]] || die "--background needs a name"; background=$2; shift 2 ;;
    --appearance) [[ $# -ge 2 ]] || die "--appearance needs knowall or nodie"; appearance=$2; shift 2 ;;
    --hide-users) [[ $# -ge 2 ]] || die "--hide-users needs a comma-separated list"; hide_users=$2; shift 2 ;;
    --remove) remove=true; shift ;;
    -h|--help) sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1 (try --help)" ;;
  esac
done

[[ $EUID -eq 0 ]] || die "run with sudo"

if $remove; then
  rm -rf -- "$dest"
  rm -f -- "$conf"
  echo "Removed the Sofa login screen. SDDM goes back to its previous theme at the next login screen."
  exit 0
fi

[[ -f $src/Main.qml && -f $src/metadata.desktop ]] || die "theme not found at $src"
[[ $background =~ ^[a-z0-9-]+$ ]] || die "background names use lower-case letters, digits and hyphens"
[[ -f $pictures/$background.jpg ]] || die "no such background: $background (choose from: $(cd "$pictures" && ls -- *.jpg | sed 's/\.jpg$//' | paste -sd' '))"
case $appearance in
  knowall) accent='#9dff0a' ;;
  nodie) accent='#f7931a' ;;
  *) die "appearance must be knowall or nodie" ;;
esac
if [[ -n $hide_users ]]; then
  IFS=',' read -r -a users <<<"$hide_users"
  for u in "${users[@]}"; do
    [[ $u =~ ^[a-z_][a-z0-9_-]*$ ]] || die "not a valid username: $u"
    getent passwd -- "$u" >/dev/null || die "no such account: $u"
  done
fi

# Build the theme in a root-owned staging folder, then swap it in, so SDDM never sees a half copy.
stage=$(mktemp -d /usr/share/sddm/themes/.sofa-install.XXXXXX)
trap 'rm -rf -- "$stage"' EXIT
cp -r --no-dereference -- "$src"/. "$stage"/
rm -f -- "$stage/backgrounds"   # in the repo this is a link to the app's pictures; copy the real files
mkdir -- "$stage/backgrounds"
cp -- "$pictures"/*.jpg "$stage/backgrounds/"
cat >"$stage/theme.conf.user" <<EOF
[General]
background=backgrounds/$background.jpg
accent=$accent
EOF
chown -R root:root -- "$stage"
chmod -R u=rwX,go=rX -- "$stage"

rm -rf -- "$dest"
mv -- "$stage" "$dest"
trap - EXIT

mkdir -p /etc/sddm.conf.d
{
  echo "# Written by sofa-launcher scripts/install-sddm-theme.sh. Remove with --remove."
  echo "[Theme]"
  echo "Current=sofa"
  if [[ -n $hide_users ]]; then
    echo
    echo "[Users]"
    echo "HideUsers=$hide_users"
  fi
} >"$conf"
chmod 644 -- "$conf"

echo "Installed the Sofa login screen (background: $background, appearance: $appearance)."
echo "It appears the next time the login screen shows (after logging out, switching account or rebooting)."
