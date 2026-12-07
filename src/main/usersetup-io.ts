import { constants, closeSync, fstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, parse } from 'node:path';
import { LEGACY_AUTOSTART_ENTRY, SERVICE_MARKER, SERVICE_NAME, autostartDesktopEntry, serviceUnit, userSetupPaths, userUnitPaths } from './usersetup';

const O_PATH = 0x200000; // Linux

/**
 * Linux directory-fd traversal: O_NOFOLLOW applies to every component, even
 * if a directory is renamed between operations. Returns null when `create` is
 * false and a component is missing.
 */
function openDirectory(directory: string, create: boolean): number | null {
  const root = parse(directory).root;
  let fd = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    for (const part of directory.slice(root.length).split('/').filter(Boolean)) {
      const child = `/proc/self/fd/${fd}/${part}`;
      if (create) {
        try { mkdirSync(child, { mode: 0o755 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      }
      let next: number;
      try { next = openSync(child, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); }
      catch (error) {
        if (!create && (error as NodeJS.ErrnoException).code === 'ENOENT') { closeSync(fd); return null; }
        throw error;
      }
      closeSync(fd);
      fd = next;
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** The text of a regular file, or null when there is none. Never opens a link or a special file for I/O. */
function readExisting(entry: string, file: string): string | null {
  let probe: number;
  try { probe = openSync(entry, O_PATH | constants.O_NOFOLLOW); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    if (!fstatSync(probe).isFile()) throw new Error(`Refusing non-regular file: ${file}`);
  } finally { closeSync(probe); }
  const input = openSync(entry, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(input).isFile()) throw new Error(`Refusing non-regular file: ${file}`);
    return readFileSync(input, 'utf8');
  } finally { closeSync(input); }
}

/** Creation uses O_EXCL, so an existing file (including a hard link) is never truncated. */
function createFile(entry: string, content: string): void {
  const output = openSync(entry, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try { writeFileSync(output, content); }
  finally { closeSync(output); }
}

/**
 * Write `content` unless a file the user may have changed is there. `replaceable` says whether
 * an existing text is one this program wrote (then it is replaced: unlink, then create).
 */
function place(directory: string, file: string, content: string, replaceable: (existing: string) => boolean): 'created' | 'current' | 'updated' | 'kept' {
  const fd = openDirectory(directory, true)!;
  try {
    const entry = `/proc/self/fd/${fd}/${basename(file)}`;
    const existing = readExisting(entry, file);
    if (existing === content) return 'current';
    if (existing !== null) {
      if (!replaceable(existing)) return 'kept';
      unlinkSync(entry);
    }
    createFile(entry, content);
    return existing === null ? 'created' : 'updated';
  } finally { closeSync(fd); }
}

/** `only`: remove the file only when its text passes (a file the user wrote stays). */
function remove(directory: string, file: string, only?: (existing: string) => boolean): 'removed' | 'absent' | 'kept' {
  const fd = openDirectory(directory, false);
  if (fd === null) return 'absent';
  try {
    const entry = `/proc/self/fd/${fd}/${basename(file)}`;
    if (only) {
      const existing = readExisting(entry, file);
      if (existing === null) return 'absent';
      if (!only(existing)) return 'kept';
    }
    // unlink removes a link itself; it never follows it.
    try { unlinkSync(entry); return 'removed'; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
      throw error;
    }
  } finally { closeSync(fd); }
}

const ownUnit = (text: string) => text.startsWith(`${SERVICE_MARKER}\n`);

/**
 * Start at login, supervised: writes the systemd user unit and the autostart entry that starts
 * it. An autostart entry written by an earlier version is replaced; any other existing file is
 * left as it is. `undo` removes the entry and the unit (only a unit this program wrote).
 */
export function setupUser(home: string, undo = false): string {
  const autostart = userSetupPaths(home);
  const unit = userUnitPaths(home);
  if (undo) {
    const entry = remove(autostart.directory, autostart.file);
    const service = remove(unit.directory, unit.file, ownUnit);
    return [
      entry === 'removed' ? `Removed: ${autostart.file}` : `Already absent: ${autostart.file}`,
      service === 'removed' ? `Removed: ${unit.file}`
        : service === 'kept' ? `Not written by Sofa (unchanged): ${unit.file}`
        : `Already absent: ${unit.file}`,
    ].join('\n');
  }
  const service = place(unit.directory, unit.file, serviceUnit(), ownUnit);
  const entry = place(autostart.directory, autostart.file, autostartDesktopEntry(), (text) => text === LEGACY_AUTOSTART_ENTRY);
  const say = (result: ReturnType<typeof place>, file: string, kept: string) =>
    result === 'created' ? `Created: ${file}`
    : result === 'updated' ? `Updated: ${file}`
    : result === 'current' ? `Already up to date: ${file}`
    : `Already exists (unchanged): ${file}${kept}`;
  return [
    say(service, unit.file, ''),
    say(entry, autostart.file, `\n  It was not written by Sofa, so it still decides how Sofa starts. For a restart after a crash, make it run: systemctl --user start ${SERVICE_NAME}`),
  ].join('\n');
}
