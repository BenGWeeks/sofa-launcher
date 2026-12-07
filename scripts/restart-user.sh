#!/usr/bin/env bash
# Restart the installed launcher as the desktop user, detached from this terminal:
# through its systemd user unit when `sofa-launcher --setup-user` has written one, directly otherwise.
#
# By default the open apps (a film, Nod.ie) stay open: `sofa-launcher --restart` makes the running
# launcher exit the way a crash recovery does, and the new one adopts their windows. Use this after
# `sudo sofa-update <version>`. A launcher older than 0.9.24 (running or installed) cannot do that:
# then it is quit completely and started again, which closes its apps this once.
#   --close-apps   quit completely first (`sofa-launcher --quit`, which closes the session's apps)
set -euo pipefail
[[ $EUID -ne 0 ]] || { echo 'Run this as the TV desktop user, without sudo.' >&2; exit 1; }
close_apps=
case "${1-}" in
  '') ;;
  --close-apps) close_apps=1 ;;
  *) echo "Usage: $0 [--close-apps]" >&2; exit 2 ;;
esac
export DISPLAY="${DISPLAY:-:0}"
binary=/opt/sofa-launcher/sofa-launcher
pattern='^/opt/sofa-launcher/sofa-launcher$'
first_restart_version=0.9.24
running() { pgrep -u "$(id -u)" -f "$pattern" >/dev/null; }
# True when version $1 (x.y.z…) is at least $first_restart_version; unknown versions are not.
can_restart() {
  [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || return 1
  [[ $(printf '%s\n' "$first_restart_version" "${BASH_REMATCH[0]}" | sort -V | head -n1) == "$first_restart_version" ]]
}
# The "version" field of a JSON file Sofa wrote (one line, written by JSON.stringify).
json_version() { sed -n 's/.*"version":"\([^"]*\)".*/\1/p' "$1" 2>/dev/null | head -n1; }
log_dir="${XDG_STATE_HOME:-$HOME/.local/state}/sofa-launcher"
logs="$log_dir/launcher.log"
unit=sofa-launcher.service
# Over SSH there may be no session variables; systemctl --user needs the user's runtime directory.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
has_unit=
systemctl --user cat "$unit" >/dev/null 2>&1 && has_unit=1
if [[ -z $close_apps ]]; then
  installed=$(dpkg-query -W -f='${Version}' sofa-launcher 2>/dev/null || true)
  if ! can_restart "$installed"; then
    echo "The installed Sofa (${installed:-version unknown}) has no --restart; restarting completely: open apps close." >&2
    close_apps=1
  elif running; then
    # The running launcher may still be the old version; sofa-launcher --restart checks this too.
    runtime="$XDG_RUNTIME_DIR/sofa-launcher"
    version=$(json_version "$runtime/running.json")
    [[ -n $version ]] || version=$(json_version "$runtime/now-playing.json")
    if ! can_restart "$version"; then
      echo "The running Sofa (${version:-version unknown}) cannot restart keeping its apps (needs $first_restart_version or later): restarting completely, so its open apps close this once." >&2
      close_apps=1
    fi
  fi
fi
if [[ -z $close_apps ]]; then
  # Restarts it keeping the apps, resets systemd's start-limit count, waits for the new launcher
  # and starts it if need be; non-zero only when Sofa is not running at the end.
  exec "$binary" --restart
fi
"$binary" --quit
for attempt in {1..50}; do
  running || break
  sleep .2
done
if running; then
  echo 'Sofa is still closing; restart stopped safely.' >&2
  exit 1
fi
started=
# After `sofa-launcher --setup-user` systemd runs the launcher and starts it again if it crashes.
if [[ -n $has_unit ]]; then
  systemctl --user daemon-reload || true
  systemctl --user reset-failed "$unit" 2>/dev/null || true
  if systemctl --user start "$unit"; then
    started=systemd
    logs="journalctl --user -u $unit"
  else
    echo 'systemd could not start Sofa; starting it directly instead.' >&2
  fi
fi
if [[ -z $started ]]; then
  mkdir -p -- "$log_dir"
  chmod 700 -- "$log_dir"
  # A new session survives a terminal closing after installation; nohup alone can
  # still leave the process in the terminal session which KDE cleans up on exit.
  umask 077
  # Keep the previous run's log: it may explain why the launcher was restarted.
  [[ -f $log_dir/launcher.log ]] && mv -f -- "$log_dir/launcher.log" "$log_dir/launcher.previous.log"
  setsid -f "$binary" >"$log_dir/launcher.log" 2>&1 </dev/null
fi
for attempt in {1..50}; do
  if running; then
    sleep 2
    if running; then
      if [[ $started == systemd ]]; then
        echo "Sofa Launcher is running under systemd ($unit), which restarts it after a crash."
      else
        echo 'Sofa Launcher is running independently of this terminal (not restarted after a crash: run sofa-launcher --setup-user).'
      fi
      exit 0
    fi
  fi
  sleep .2
done
echo "Sofa did not stay running. Check $logs" >&2
exit 1
