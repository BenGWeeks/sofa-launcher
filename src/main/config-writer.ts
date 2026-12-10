import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, basename, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import { MAX_PAIRING_PORT, MAX_TRANSCRIPT_HOURS, MIN_PAIRING_PORT, MIN_TRANSCRIPT_HOURS, parseConfig } from './config';
import type { Background, Theme } from '@shared/types';
import { BROWSER_IDS, type BrowserChoice } from '../shared/browsers';
import { BACKGROUND_IDS } from '@shared/backgrounds';
import { SCREEN_NAME } from './screens';
import { launchIdentity } from './launch-identity';

export function validateTheme(value: unknown): Theme {
  if (value !== 'knowall' && value !== 'nodie') throw new Error('Invalid theme');
  return value;
}

export function validateBackground(value: unknown): Background {
  if (typeof value !== 'string' || !(BACKGROUND_IDS as readonly string[]).includes(value)) throw new Error('Invalid background');
  return value as Background;
}

/** Preserve comments, spacing and every other key. Refuse unusual TOML we cannot edit safely. */
function editUiString(source: string, name: 'theme' | 'background' | 'browser' | 'screen', value: string): string {
  parseConfig(source);
  const keyPattern = `(?:${name}|"${name}"|'${name}')`;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*\[\s*ui\s*\]\s*(?:#.*)?$/.test(line));
  if (start < 0) {
    lines.push('', '[ui]', `${name} = "${value}"`, '');
  } else {
    let end = lines.findIndex((line, i) => i > start && /^\s*\[/.test(line));
    if (end < 0) end = lines.length;
    const key = lines.findIndex((line, i) => i > start && i < end && new RegExp(`^\\s*${keyPattern}\\s*=`).test(line));
    if (key < 0) lines.splice(start + 1, 0, `${name} = "${value}"`);
    else lines[key] = lines[key]!.replace(new RegExp(`^(\\s*${keyPattern}\\s*=\\s*)(?:"[^"]*"|'[^']*')`), `$1"${value}"`);
  }
  const edited = lines.join(newline);
  const expected = parse(source);
  const ui = (expected.ui ?? parse('')) as ReturnType<typeof parse>;
  ui[name] = value;
  expected.ui = ui;
  if (!isDeepStrictEqual(parse(edited), expected)) throw new Error(`Cannot safely edit ui.${name} in this TOML layout`);
  parseConfig(edited);
  return edited;
}

export function editTheme(source: string, value: unknown): string {
  return editUiString(source, 'theme', validateTheme(value));
}

export function editBackground(source: string, value: unknown): string {
  return editUiString(source, 'background', validateBackground(value));
}

/** Walk directories with O_NOFOLLOW and keep the final directory pinned across read + rename (Linux). */
function openDirectory(path: string): number {
  let fd = openSync('/', constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    for (const part of resolve(path).split('/').filter(Boolean)) {
      const next = openSync(`/proc/self/fd/${fd}/${part}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      closeSync(fd);
      fd = next;
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** Atomic replacement, exclusive random temp file, preserved permissions; no symlink targets or parents. */
export function writeTheme(path: string, value: unknown): void {
  validateTheme(value);
  writeEdited(path, (source) => editTheme(source, value));
}

export function writeBackground(path: string, value: unknown): void {
  validateBackground(value);
  writeEdited(path, (source) => editBackground(source, value));
}

function writeEdited(path: string, edit: (source: string) => string): void {
  writeFileAtomic(path, edit);
}

/**
 * Read a regular file (never through a symlink, at any level of its path); null if it doesn't exist.
 * Throws if it is something else, or bigger than `maxBytes`.
 */
export function readFileSafely(path: string, maxBytes = 1_000_000): string | null {
  const directory = openDirectory(dirname(path));
  try {
    return readPinned(`/proc/self/fd/${directory}/${basename(path)}`, maxBytes)?.source ?? null;
  } finally { closeSync(directory); }
}

function readPinned(target: string, maxBytes: number): { source: string; mode: number } | null {
  let fd: number;
  try {
    fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Config must be a regular file');
    if (stat.size > maxBytes) throw new Error('File is too large');
    return { source: readFileSync(fd, 'utf8'), mode: stat.mode & 0o777 };
  } finally { closeSync(fd); }
}

/**
 * Atomic replacement: exclusive random temp file in the same (pinned) directory, fsync, rename.
 * Refuses symlinked targets and parents. Keeps the existing file's permissions unless `mode` is
 * given; new files are 0600. `edit` gets the current text ("" if none) and returns the new content.
 */
export function writeFileAtomic(path: string, edit: (source: string) => string | Uint8Array, opts: { mode?: number; maxBytes?: number } = {}): void {
  const directory = openDirectory(dirname(path));
  const target = `/proc/self/fd/${directory}/${basename(path)}`;
  const temp = `/proc/self/fd/${directory}/.config-${randomUUID()}.tmp`;
  try {
    const existing = readPinned(target, opts.maxBytes ?? 10_000_000);
    const mode = opts.mode ?? existing?.mode ?? 0o600;
    const edited = edit(existing?.source ?? '');
    const out = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      fchmodSync(out, mode);
      writeFileSync(out, edited);
      fsyncSync(out);
    } finally { closeSync(out); }
    try {
      if (lstatSync(target).isSymbolicLink()) throw new Error('Config must not be a symlink');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    renameSync(temp, target);
    fsyncSync(directory);
  } finally {
    try { unlinkSync(temp); } catch { /* renamed or never created */ }
    closeSync(directory);
  }
}

export function validateBrowser(value: unknown): BrowserChoice {
  if (value !== 'default' && !(BROWSER_IDS as readonly unknown[]).includes(value)) throw new Error('Invalid browser');
  return value as BrowserChoice;
}

export function editBrowser(source: string, value: unknown): string {
  return editUiString(source, 'browser', validateBrowser(value));
}

export function writeBrowser(path: string, value: unknown): void {
  validateBrowser(value);
  writeEdited(path, (source) => editBrowser(source, value));
}

/** "auto" or a connector name: plain characters only, as it is written into the TOML file. */
export function validateScreen(value: unknown): string {
  if (typeof value !== 'string' || !SCREEN_NAME.test(value)) throw new Error('Invalid screen');
  return value;
}

export function editScreen(source: string, value: unknown): string {
  return editUiString(source, 'screen', validateScreen(value));
}

export function writeScreen(path: string, value: unknown): void {
  validateScreen(value);
  writeEdited(path, (source) => editScreen(source, value));
}

/**
 * Set a key that lives above the first [section]: `literal` is its value as TOML writes it
 * (true, "home"), `value` what that parses to, `written` what an existing value looks like. An
 * existing line is rewritten in place; otherwise one is added just above the first [section]
 * (or at the end of a file without one). Keeps comments, spacing and every other key; refuses a
 * layout it cannot edit safely.
 */
function editTopValue(source: string, name: 'voice_echo_cancel' | 'wake_word' | 'voice_transcripts' | 'piggy_pairing_port', literal: string, value: boolean | string | number, written: string): string {
  parseConfig(source);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  let end = lines.findIndex((line) => /^\s*\[/.test(line));
  if (end < 0) end = lines.length;
  const assignment = new RegExp(`^(\\s*${name}\\s*=\\s*)(?:${written})`);
  const key = lines.findIndex((line, i) => i < end && assignment.test(line));
  if (key >= 0) lines[key] = lines[key]!.replace(assignment, `$1${literal}`);
  else if (end === lines.length) {
    if (lines.at(-1) === '') lines.pop();
    lines.push(...(lines.length ? [''] : []), `${name} = ${literal}`, '');
  } else lines.splice(end, 0, `${name} = ${literal}`, '');
  const edited = lines.join(newline);
  const expected = parse(source);
  expected[name] = value;
  if (!isDeepStrictEqual(parse(edited), expected)) throw new Error(`Cannot safely edit ${name} in this TOML layout`);
  parseConfig(edited);
  return edited;
}

export function validateEchoCancel(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Invalid echo cancelling choice');
  return value;
}

export function editEchoCancel(source: string, value: unknown): string {
  const on = validateEchoCancel(value);
  return editTopValue(source, 'voice_echo_cancel', String(on), on, 'true\\b|false\\b');
}

export function writeEchoCancel(path: string, value: unknown): void {
  validateEchoCancel(value);
  writeEdited(path, (source) => editEchoCancel(source, value));
}

export type WakeWordChoice = 'off' | 'home' | 'always';

export function validateWakeWord(value: unknown): WakeWordChoice {
  if (value !== 'off' && value !== 'home' && value !== 'always') throw new Error('Invalid wake word setting');
  return value;
}

/** `wake_word`: where "Hey Nodie" is listened for (Settings → Hey Nodie writes this). */
export function editWakeWord(source: string, value: unknown): string {
  const choice = validateWakeWord(value);
  return editTopValue(source, 'wake_word', `"${choice}"`, choice, '"[^"]*"|\'[^\']*\'');
}

export function writeWakeWord(path: string, value: unknown): void {
  validateWakeWord(value);
  writeEdited(path, (source) => editWakeWord(source, value));
}

/** `voice_transcripts`: "off", or how many hours what Nod.ie heard and replied is kept (Settings → Hey Nodie writes this). */
export type VoiceTranscriptsChoice = 'off' | number;

export function validateVoiceTranscripts(value: unknown): VoiceTranscriptsChoice {
  if (value === 'off') return value;
  if (typeof value === 'number' && Number.isInteger(value) && value >= MIN_TRANSCRIPT_HOURS && value <= MAX_TRANSCRIPT_HOURS) return value;
  throw new Error('Invalid voice transcripts setting');
}

export function editVoiceTranscripts(source: string, value: unknown): string {
  const choice = validateVoiceTranscripts(value);
  // An existing value of any kind is replaced, a bad one included (it was read as off).
  return editTopValue(source, 'voice_transcripts', choice === 'off' ? '"off"' : String(choice), choice, '"[^"]*"|\'[^\']*\'|[-+0-9_.eE]+|true\\b|false\\b');
}

export function writeVoiceTranscripts(path: string, value: unknown): void {
  validateVoiceTranscripts(value);
  writeEdited(path, (source) => editVoiceTranscripts(source, value));
}

/** `piggy_pairing_port`: the port of Lightning Piggy's add-from-phone page (an unprivileged TCP port). */
export function validatePiggyPairingPort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_PAIRING_PORT || value > MAX_PAIRING_PORT) throw new Error('Invalid Lightning Piggy pairing port');
  return value;
}

export function editPiggyPairingPort(source: string, value: unknown): string {
  const port = validatePiggyPairingPort(value);
  return editTopValue(source, 'piggy_pairing_port', String(port), port, '[-+0-9_]+');
}

export function writePiggyPairingPort(path: string, value: unknown): void {
  validatePiggyPairingPort(value);
  writeEdited(path, (source) => editPiggyPairingPort(source, value));
}

/** An `[[apps]]` id as config.toml allows it (config.ts): plain characters only, as it goes into a pattern. */
export function validateAppId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(value)) throw new Error('Invalid app id');
  return value;
}

export function validatePauseWhenLeft(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Invalid pauseWhenLeft choice');
  return value;
}

/**
 * `pauseWhenLeft` of one `[[apps]]` entry (Menu → "Keep playing when I leave"). The value is
 * always written out, never left to the default: what the default is depends on the catalogue
 * entry and its type (kept-music.ts), and an explicit line says what the toggle chose. An existing
 * line is rewritten in place; otherwise one is added just under the entry's `id`. Keeps comments,
 * spacing and every other key and entry. Refuses an app that isn't exactly one `[[apps]]` entry
 * written as `[[apps]]` + `id = "…"` (a detected Steam game, an inline table, a dotted key), and
 * any layout where the edit would change anything but this one value.
 */
export function editAppPauseWhenLeft(source: string, id: unknown, value: unknown, identity?: string): string {
  const appId = validateAppId(id);
  const pause = validatePauseWhenLeft(value);
  // As the Menu finds it: hidden entries too (shown again through Edit home screen).
  const parsed = parseConfig(source);
  const onDisk = parsed.configuredApps.find((c) => c.app.id === appId)?.app;
  // The file as it is now must still give this id the app the toggle was shown for (a config
  // saved since may have given the id to another app, before Sofa has reloaded it).
  if (identity !== undefined && (!onDisk || launchIdentity(onDisk, parsed.ui.browser) !== identity)) throw new SettingsChangedError(appId);
  // Each line keeps its own ending (a file mixing LF and CRLF stays as it was).
  const pieces = source.split(/(\r?\n)/);
  const lines: string[] = [];
  const endings: string[] = [];
  for (let i = 0; i < pieces.length; i += 2) { lines.push(pieces[i]!); endings.push(pieces[i + 1] ?? ''); }
  const header = /^\s*\[\[\s*apps\s*\]\]\s*(?:#.*)?$/;
  const idLine = new RegExp(`^(\\s*)(?:id|"id"|'id')\\s*=\\s*(?:"${appId}"|'${appId}')\\s*(?:#.*)?$`);
  const entries: { id: number; end: number }[] = [];
  lines.forEach((line, start) => {
    if (!header.test(line)) return;
    let end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
    if (end < 0) end = lines.length;
    const at = lines.findIndex((l, i) => i > start && i < end && idLine.test(l));
    if (at >= 0) entries.push({ id: at, end });
  });
  if (entries.length !== 1) throw new Error(`Cannot safely edit pauseWhenLeft for app "${appId}": ${entries.length ? 'it is listed more than once' : 'no [[apps]] entry has that id'}`);
  const { id: at, end } = entries[0]!;
  const assignment = /^(\s*(?:pauseWhenLeft|"pauseWhenLeft"|'pauseWhenLeft')\s*=\s*)(?:true|false)\b/;
  // The key's line may come before `id` in the entry: look from the entry's header.
  let start = at;
  while (start > 0 && !header.test(lines[start]!)) start--;
  const key = lines.findIndex((l, i) => i > start && i < end && assignment.test(l));
  if (key >= 0) lines[key] = lines[key]!.replace(assignment, `$1${pause}`);
  else {
    // Under the id line, with its ending (or the file's usual one when the id line is the last, with none).
    const usual = source.includes('\r\n') && !/(^|[^\r])\n/.test(source) ? '\r\n' : '\n';
    const ending = endings[at] || usual;
    lines.splice(at + 1, 0, `${idLine.exec(lines[at]!)![1]}pauseWhenLeft = ${pause}`);
    endings.splice(at + 1, 0, endings[at] ? ending : '');
    endings[at] = ending;
  }
  const edited = lines.map((line, i) => line + endings[i]).join('');
  const expected = parse(source);
  const entry = (expected.apps as Record<string, unknown>[] | undefined)?.find((a) => a.id === appId);
  if (!entry) throw new Error(`Cannot safely edit pauseWhenLeft for app "${appId}"`);
  entry.pauseWhenLeft = pause;
  if (!isDeepStrictEqual(parse(edited), expected)) throw new Error(`Cannot safely edit pauseWhenLeft for app "${appId}" in this TOML layout`);
  parseConfig(edited);
  return edited;
}

/** editAppPauseWhenLeft's refusal when the id no longer launches the app it was asked for. */
export class SettingsChangedError extends Error {
  constructor(appId: string) {
    super(`The [[apps]] entry "${appId}" now launches another app`);
    this.name = 'SettingsChangedError';
  }
}

/** `identity` (launch-identity.ts): the app the toggle was shown for, checked against the file as read for the write. */
export function writeAppPauseWhenLeft(path: string, id: unknown, value: unknown, identity?: string): void {
  validateAppId(id);
  validatePauseWhenLeft(value);
  writeEdited(path, (source) => editAppPauseWhenLeft(source, id, value, identity));
}
