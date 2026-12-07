import { isAbsolute, join, resolve } from 'node:path';

export const SERVICE_NAME = 'sofa-launcher.service';

/** Intentionally fixed to the TV user's ~/.config, independent of launcher config. */
export function userSetupPaths(home: string): { directory: string; file: string } {
  if (!isAbsolute(home)) throw new Error('Home directory must be absolute');
  const directory = join(resolve(home), '.config', 'autostart');
  return { directory, file: join(directory, 'sofa-launcher.desktop') };
}

/** Where the user's own systemd units live. */
export function userUnitPaths(home: string): { directory: string; file: string } {
  if (!isAbsolute(home)) throw new Error('Home directory must be absolute');
  const directory = join(resolve(home), '.config', 'systemd', 'user');
  return { directory, file: join(directory, SERVICE_NAME) };
}

/** The entry written up to 0.9.14: starts the launcher directly, so nothing restarts it after a crash. */
export const LEGACY_AUTOSTART_ENTRY =
  '[Desktop Entry]\nType=Application\nName=Sofa Launcher\nExec=/usr/bin/sofa-launcher\nX-GNOME-Autostart-enabled=true\nNoDisplay=false\n';

/**
 * A systemd user service gets systemd's environment, not the login session's. Plasma copies
 * the session's into systemd at login; these are copied again just before the start, so the
 * service can reach the display and name its session (lock checks, Log off, Switch account).
 */
export const SESSION_ENVIRONMENT = ['DISPLAY', 'XAUTHORITY', 'XDG_SESSION_ID', 'XDG_SEAT_PATH', 'XDG_SESSION_PATH', 'XDG_CURRENT_DESKTOP'];

/**
 * Login still goes through the desktop's autostart, which every Plasma session runs. The entry
 * asks systemd to start the service; where that fails (no user systemd, unit missing, start
 * limit reached) it starts the launcher directly, as before. One entry, so never two starts.
 */
export function autostartDesktopEntry(): string {
  const exec = `sh -c "systemctl --user import-environment ${SESSION_ENVIRONMENT.join(' ')} 2>/dev/null; systemctl --user reset-failed ${SERVICE_NAME} 2>/dev/null; systemctl --user start ${SERVICE_NAME} || exec /usr/bin/sofa-launcher"`;
  return `[Desktop Entry]\nType=Application\nName=Sofa Launcher\nExec=${exec}\nX-GNOME-Autostart-enabled=true\nNoDisplay=false\n`;
}

/** First line of a unit this program wrote: only such a file is ever replaced or removed. */
export const SERVICE_MARKER = '# Written by sofa-launcher --setup-user. Do not edit: it is replaced on the next setup.';

/**
 * systemd starts the launcher again when it crashes: 2 s later, at most 5 times in 5 minutes
 * (the launcher's own recovery exits stay below that: 3 in 5 minutes, see recovery.ts).
 * KillMode=process: a restart must not take the apps the launcher opened (a film, Nod.ie)
 * down with it; they are closed by the launcher itself when it quits in the ordinary way.
 * A normal exit (`sofa-launcher --quit`, Power > Close) is not a failure and is not restarted.
 * `sofa-launcher --restart` (an update) exits with status 75 on purpose, so the unit starts the
 * new version; it counts towards systemd's start limit, not towards the launcher's crash budget.
 */
export function serviceUnit(): string {
  return [
    SERVICE_MARKER,
    `# Changes belong in a drop-in: systemctl --user edit ${SERVICE_NAME}`,
    '[Unit]',
    'Description=Sofa Launcher',
    'PartOf=graphical-session.target',
    'After=graphical-session-pre.target',
    'StartLimitIntervalSec=300',
    'StartLimitBurst=5',
    '',
    '[Service]',
    'Type=exec',
    'ExecStart=/opt/sofa-launcher/sofa-launcher',
    'Environment=SOFA_SUPERVISED=1',
    'Restart=on-failure',
    'RestartSec=2',
    'KillMode=process',
    // One of the launcher's helper processes killed for memory is not a failure of the unit:
    // the launcher notices and reloads that window itself.
    'OOMPolicy=continue',
    'TimeoutStopSec=10',
    '',
  ].join('\n');
}
