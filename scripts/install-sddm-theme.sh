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
#                  They can still sign in with "Someone else". Run again without it to keep the
#                  current list; --hide-users '' shows every account again.
#
# Run it from a checkout that only administrators can change: the theme sees every password typed.
# It copies the theme to /usr/share/sddm/themes/sofa and selects it in
# /etc/sddm.conf.d/zz-sofa-theme.conf ("zz-" so it is read after the distro's kde_settings.conf).
# It never turns on automatic login. The change shows the next time the login screen appears.
set -euo pipefail
umask 022

# Tests point this at a temporary folder; it is never set in real use.
root_dir=${SOFA_SDDM_TEST_ROOT:-}

die() { echo "install-sddm-theme: $*" >&2; exit 1; }

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
src=$repo/sddm-theme/sofa
pictures=$repo/src/renderer/src/assets/backgrounds
themes=$root_dir/usr/share/sddm/themes
dest=$themes/sofa
conf_dir=$root_dir/etc/sddm.conf.d
conf=$conf_dir/zz-sofa-theme.conf
main_conf=$root_dir/etc/sddm.conf

background=smoke-left
appearance=knowall
hide_users=
hide_users_given=false
remove=false

while [[ $# -gt 0 ]]; do
  case $1 in
    --background) [[ $# -ge 2 ]] || die "--background needs a name"; background=$2; shift 2 ;;
    --appearance) [[ $# -ge 2 ]] || die "--appearance needs knowall or nodie"; appearance=$2; shift 2 ;;
    --hide-users) [[ $# -ge 2 ]] || die "--hide-users needs a comma-separated list"; hide_users=$2; hide_users_given=true; shift 2 ;;
    --remove) remove=true; shift ;;
    -h|--help) sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1 (try --help)" ;;
  esac
done

[[ $EUID -eq 0 || -n $root_dir ]] || die "run with sudo"

if $remove; then
  rm -rf -- "$dest"
  rm -f -- "$conf"
  echo "Removed the Sofa login screen. SDDM goes back to its previous theme at the next login screen."
  exit 0
fi

[[ -n $root_dir || -d /usr/share/sddm ]] || die "SDDM isn't installed here (no /usr/share/sddm), so there's no login screen to theme"
[[ -f $src/Main.qml && -f $src/metadata.desktop ]] || die "theme not found at $src"
[[ $background =~ ^[a-z0-9-]+$ ]] || die "background names use lower-case letters, digits and hyphens"
[[ -f $pictures/$background.jpg ]] || die "no such background: $background (choose from: $(cd "$pictures" && ls -- *.jpg | sed 's/\.jpg$//' | paste -sd' '))"
case $appearance in
  knowall) accent='#9dff0a' ;;
  nodie) accent='#f7931a' ;;
  *) die "appearance must be knowall or nodie" ;;
esac
# Run again without --hide-users: keep the accounts hidden last time, rather than showing them.
if ! $hide_users_given && [[ -f $conf ]]; then
  hide_users=$(sed -n 's/^HideUsers=//p' -- "$conf" | head -n 1)
fi
# The whole value, not just its first line: anything else would be written into the config.
user_list='^[a-z_][a-z0-9_-]*(,[a-z_][a-z0-9_-]*)*$'
users=()
if [[ -n $hide_users ]]; then
  [[ $hide_users =~ $user_list ]] || die "--hide-users must be account names separated by commas"
  IFS=',' read -r -a users <<<"$hide_users"
  for u in "${users[@]}"; do
    getent passwd -- "$u" >/dev/null || die "no such account: $u (to change the hidden accounts, pass --hide-users)"
  done
fi

# Root copies these files into the login screen, which sees every password typed. Refuse them if
# anyone but root or the administrator running sudo could change them, or a folder above them.
check_source() {
  local admin=${SUDO_UID:-0} path dir owner mode bad fix
  fix="Make the checkout owned by root or by you, and writable only by its owner: sudo chown -R \"\$(id -un)\": \"$repo\" && chmod -R go-w \"$repo\" (and chmod go-w on any parent folder named here)."
  for path in "$src" "$pictures" "$repo/docs/screenshots/login-people.png"; do
    dir=$(realpath -e -- "$path") || die "can't resolve $path"
    while :; do
      read -r owner mode < <(stat -c '%u %a' -- "$dir")
      [[ $owner == 0 || $owner == "$admin" || $owner == "$EUID" ]] ||
        die "refusing to install from $src: $dir belongs to user ID $owner, who could change the login screen. $fix"
      (( (8#$mode & 8#022) == 0 )) ||
        die "refusing to install from $src: $dir can be changed by its group or by other users (mode $mode). $fix"
      [[ $dir == / ]] && break
      dir=$(dirname -- "$dir")
    done
  done
  # Everything inside, too. Only the backgrounds link may be a link; it's replaced by real copies.
  bad=$(find "$src" "$pictures" -type l ! -path "$src/backgrounds" -print -quit)
  [[ -z $bad ]] || die "refusing to install from $src: $bad is a symbolic link"
  bad=$(find "$src" "$pictures" ! -type l \( -perm /022 -o \( ! -uid 0 ! -uid "$admin" ! -uid "$EUID" \) \) -print -quit)
  [[ -z $bad ]] || die "refusing to install from $src: $bad can be changed by a user other than root or you. $fix"
}
# Tests use a temporary root and the developer's own checkout; nothing is installed for SDDM there.
[[ -n $root_dir ]] || check_source

# Build the theme in a root-owned staging folder, then swap it in, so SDDM never sees a half copy.
install -d -m 755 -- "$themes"
stage=$(mktemp -d "$themes/.sofa-install.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cp -r --no-dereference -- "$src"/. "$stage"/
rm -f -- "$stage/backgrounds"   # in the repo this is a link to the app's pictures; copy the real files
mkdir -- "$stage/backgrounds"
cp -- "$pictures"/*.jpg "$stage/backgrounds/"
cp -- "$repo/docs/screenshots/login-people.png" "$stage/preview.png"   # shown in System Settings
cat >"$stage/theme.conf.user" <<EOF
[General]
background=backgrounds/$background.jpg
accent=$accent
EOF
[[ -n $root_dir ]] || chown -R root:root -- "$stage"
chmod -R u=rwX,go=rX -- "$stage"

rm -rf -- "$dest"
mv -- "$stage" "$dest"
trap - EXIT

# The greeter runs as the sddm user: the folder and file must be readable by everyone.
install -d -m 755 -- "$conf_dir"
conf_new=$(mktemp "$conf_dir/.zz-sofa-theme.XXXXXX")
{
  echo "# Written by sofa-launcher scripts/install-sddm-theme.sh. Remove with --remove."
  echo "[General]"
  echo "# No input method: SDDM's default (qtvirtualkeyboard) pops up Qt's own keyboard over the"
  echo "# password box, and the remote can't use it. The theme has its own (the Input button)."
  echo "InputMethod="
  echo
  echo "[Theme]"
  echo "Current=sofa"
  if [[ ${#users[@]} -gt 0 ]]; then
    echo
    echo "[Users]"
    echo "HideUsers=$(IFS=','; echo "${users[*]}")"
  fi
} >"$conf_new"
chmod 644 -- "$conf_new"
mv -f -- "$conf_new" "$conf"

# SDDM reads /etc/sddm.conf after the drop-in folder, so settings there win. Say so; don't edit it.
if [[ -f $main_conf ]]; then
  section=
  while IFS= read -r line; do
    line=${line//[[:space:]]/}   # SDDM allows "Key = value"
    [[ $line =~ ^\[(.*)\] ]] && { section=${BASH_REMATCH[1]}; continue; }
    case "$section/$line" in
      Theme/Current=*) [[ $line == Current=sofa ]] || echo "Warning: $main_conf sets [Theme] $line, which overrides the Sofa login screen." >&2 ;;
      Users/HideUsers=*) echo "Warning: $main_conf sets [Users] $line, which overrides --hide-users." >&2 ;;
      General/InputMethod=?*) echo "Warning: $main_conf sets [General] $line, which pops up a keyboard the remote can't use." >&2 ;;
      Autologin/User=?*) echo "Warning: $main_conf turns on automatic login ($line), so the login screen shows only after logging out or switching account." >&2 ;;
    esac
  done <"$main_conf"
fi
for f in "$conf_dir"/*.conf; do
  [[ -f $f && $f != "$conf" ]] || continue
  grep -qE '^User=.+' -- "$f" && grep -q '^\[Autologin\]' -- "$f" &&
    echo "Warning: $f may turn on automatic login, so the login screen shows only after logging out or switching account." >&2
done
true

echo "Installed the Sofa login screen (background: $background, appearance: $appearance${users[0]+, hiding: $(IFS=','; echo "${users[*]}")})."
echo "It appears the next time the login screen shows (after logging out, switching account or rebooting)."
