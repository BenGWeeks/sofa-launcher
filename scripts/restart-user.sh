#!/usr/bin/env bash
# Restart the installed launcher as the desktop user, detached from this terminal:
# through its systemd user unit when `sofa-launcher --setup-user` has written one, directly otherwise.
#
# By default the open apps (a film, Nod.ie) stay open: `sofa-launcher --restart` makes the running
# launcher exit the way a crash recovery does, and the new one adopts their windows. Use this after
# `sudo sofa-update <version>`.
#   --close-apps   quit completely first (`sofa-launcher --quit`, which closes the session's apps)
set -euo pipefail
[[ $EUID -ne 0 ]] || { echo 'Run this as the TV desktop user, without sudo.' >&2; exit 1; }
close_apps=
kept=
case "${1-}" in
  '') ;;
  --close-apps) close_apps=1 ;;
  *) echo "Usage: $0 [--close-apps]" >&2; exit 2 ;;
esac
export DISPLAY="${DISPLAY:-:0}"
binary=/opt/sofa-launcher/sofa-launcher
pattern='^/opt/sofa-launcher/sofa-launcher$'
running() { pgrep -u "$(id -u)" -f "$pattern" >/dev/null; }
log_dir="${XDG_STATE_HOME:-$HOME/.local/state}/sofa-launcher"
logs="$log_dir/launcher.log"
unit=sofa-launcher.service
# Over SSH there may be no session variables; systemctl --user needs the user's runtime directory.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
has_unit=
systemctl --user cat "$unit" >/dev/null 2>&1 && has_unit=1
if [[ -n $close_apps ]]; then
  "$binary" --quit
  for attempt in {1..50}; do
    running || break
    sleep .2
  done
  if running; then
    echo 'Sofa is still closing; restart stopped safely.' >&2
    exit 1
  fi
else
  # The launcher's main process is the only one started without arguments.
  old_pid=$(pgrep -o -u "$(id -u)" -f "$pattern" || true)
  if [[ -n $old_pid ]]; then
    "$binary" --restart || true
    kept=1
    for attempt in {1..50}; do
      kill -0 "$old_pid" 2>/dev/null || break
      sleep .2
    done
    if kill -0 "$old_pid" 2>/dev/null; then
      echo 'Sofa is still closing; restart stopped safely.' >&2
      exit 1
    fi
    # systemd starts it again 2 s after it exits (RestartSec); otherwise it relaunched itself.
    for attempt in {1..40}; do
      running && break
      sleep .2
    done
  fi
fi
started=
if running; then
  # Restarted for us (by systemd, or by the launcher itself): nothing to start.
  if [[ -n $has_unit ]] && systemctl --user is-active --quiet "$unit"; then
    started=systemd
    logs="journalctl --user -u $unit"
  else
    started=self
  fi
# After `sofa-launcher --setup-user` systemd runs the launcher and starts it again if it crashes.
elif [[ -n $has_unit ]]; then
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
      [[ -z $kept ]] || echo 'Open apps were kept open.'
      exit 0
    fi
  fi
  sleep .2
done
echo "Sofa did not stay running. Check $logs" >&2
exit 1
