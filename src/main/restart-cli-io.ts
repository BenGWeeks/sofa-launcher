/** The real steps for `sofa-launcher --restart` (see restart-cli.ts). */
import { app } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { NOW_PLAYING_FILE, runtimeDir } from './now-playing';
import { RUNNING_FILE, pickResident, runningVersion, type ProcessInfo, type RestartDeps } from './restart-cli';
import { SERVICE_NAME } from './usersetup';

const run = (file: string, args: string[], timeout = 15_000) => new Promise<boolean>((resolve) => {
  execFile(file, args, { timeout }, (error) => resolve(!error));
});
const readText = (file: string | null): string | null => {
  if (!file) return null;
  try { return readFileSync(file, 'utf8'); } catch { return null; }
};

/** Our own processes, from /proc. */
function ownProcesses(): ProcessInfo[] {
  const uid = process.getuid?.();
  const list: ProcessInfo[] = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const status = readFileSync(`/proc/${name}/status`, 'utf8');
      if (uid !== undefined && !new RegExp(`^Uid:\\s+${uid}\\s`, 'm').test(status)) continue;
      const args = readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0').filter(Boolean);
      // Field 22 of stat, counted after the command name's closing bracket.
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const startTicks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
      list.push({ pid: Number(name), args, startTicks });
    } catch { /* gone, or not ours to read */ }
  }
  return list;
}

export function restartDeps(): RestartDeps {
  const exec = process.execPath;
  let hasUnit: boolean | undefined;
  const unit = async () => hasUnit ??= await run('systemctl', ['--user', 'cat', SERVICE_NAME]);
  const dir = runtimeDir();
  return {
    runningPid: () => pickResident(ownProcesses(), exec, process.pid),
    versionOf: (pid) => runningVersion({
      running: readText(dir && join(dir, RUNNING_FILE)),
      nowPlaying: readText(dir && join(dir, NOW_PLAYING_FILE)),
    }, pid),
    alive: (pid) => {
      try { process.kill(pid, 0); return true; }
      catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
    },
    sendRestart: () => {
      // Holding the lock means the old launcher has just gone: nothing to tell, and not ours to keep.
      if (app.requestSingleInstanceLock({ restart: true })) app.releaseSingleInstanceLock();
    },
    quit: () => new Promise<void>((resolve) => {
      const child = spawn(exec, ['--quit'], { stdio: 'ignore' });
      const timer = setTimeout(() => { child.kill(); resolve(); }, 15_000);
      child.once('error', () => { clearTimeout(timer); resolve(); });
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    }),
    resetFailed: async () => { if (await unit()) await run('systemctl', ['--user', 'reset-failed', SERVICE_NAME]); },
    start: async () => {
      if (await unit()) {
        if (await run('systemctl', ['--user', 'start', SERVICE_NAME], 30_000)) return;
        console.error('systemd could not start Sofa; starting it directly instead.');
      }
      // As scripts/restart-user.sh does: its own session, so closing this terminal leaves it running.
      const logDir = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'sofa-launcher');
      mkdirSync(logDir, { recursive: true, mode: 0o700 });
      const log = join(logDir, 'launcher.log');
      try { renameSync(log, join(logDir, 'launcher.previous.log')); } catch { /* no earlier log */ }
      const fd = openSync(log, 'a', 0o600);
      try { spawn(exec, [], { detached: true, stdio: ['ignore', fd, fd] }).unref(); }
      finally { closeSync(fd); }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    log: (line) => console.log(line),
  };
}
