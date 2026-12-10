import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync, statSync, readdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editAppPauseWhenLeft, writeAppPauseWhenLeft, SettingsChangedError, editBackground, editTheme, writeBackground, writeTheme, editBrowser, writeBrowser, editScreen, editEchoCancel, writeEchoCancel, editWakeWord, writeWakeWord, editVoiceTranscripts, writeVoiceTranscripts, validateVoiceTranscripts } from '../src/main/config-writer';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
import { launchIdentity } from '../src/main/launch-identity';

const directories: string[] = [];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'sofa-theme-'));
  directories.push(dir);
  return { dir, path: join(dir, 'config.toml') };
}
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('theme-only config edits', () => {
  it('preserves comments, whitespace, quoted keys, other sections and CRLF', () => {
    const source = '# TV\r\n[ui] # appearance\r\ndefaultBrowser = "edge"\r\n  "theme" = \'knowall\'  # keep\r\n\r\n[buttons]\r\n# theme = "ignore"\r\n';
    expect(editTheme(source, 'nodie')).toBe(source.replace("'knowall'", '"nodie"'));
  });
  it('adds a key under an existing ui section', () => {
    const source = '[ui]\ndefaultBrowser = "edge"\n[buttons]\n';
    expect(editTheme(source, 'nodie')).toBe('[ui]\ntheme = "nodie"\ndefaultBrowser = "edge"\n[buttons]\n');
  });
  it('adds ui when absent without changing app fields', () => {
    const source = '# apps\n[[apps]]\nid="x"\ncatalogue="netflix"\n';
    const result = editTheme(source, 'nodie');
    expect(result.startsWith(source)).toBe(true);
    expect(parseConfig(result)).toEqual({ ...parseConfig(source), ui: { browser: 'default', theme: 'nodie', background: 'midnight', backgroundMotion: true, screen: 'auto' } });
  });
  it('edits the background without touching the theme or comments', () => {
    const source = '[ui]\ntheme = "nodie" # keep\nbackground = "midnight"\n[buttons]\n';
    expect(editBackground(source, 'planet')).toBe(source.replace('"midnight"', '"planet"'));
    expect(editBackground('[ui]\ntheme = "nodie"\n', 'smoke-right')).toBe('[ui]\nbackground = "smoke-right"\ntheme = "nodie"\n');
    expect(editBackground('[ui]\n', 'moonwalk')).toBe('[ui]\nbackground = "moonwalk"\n');
    expect(() => editBackground('', 'beach')).toThrow('Invalid background');
    expect(() => editBackground('', '../planet')).toThrow('Invalid background');
  });
  it('rejects invalid values and unsafe alternative TOML layouts', () => {
    expect(() => editTheme('', 'orange')).toThrow('Invalid theme');
    expect(() => editTheme('ui = { theme = "knowall" }', 'nodie')).toThrow();
  });
  it.each([0o600, 0o640, 0o644, 0o400])('replaces atomically preserving mode %s with no leftover temp files', (mode) => {
    const { dir, path } = fixture();
    writeFileSync(path, '[ui]\ntheme = "knowall" # keep\n', { mode: 0o600 });
    chmodSync(path, mode);
    const inode = statSync(path).ino;
    writeTheme(path, 'nodie');
    expect(readFileSync(path, 'utf8')).toBe('[ui]\ntheme = "nodie" # keep\n');
    expect(statSync(path).ino).not.toBe(inode);
    expect(statSync(path).mode & 0o777).toBe(mode);
    expect(readdirSync(dir)).toEqual(['config.toml']);
  });
  it('creates a missing config privately', () => {
    const { path } = fixture();
    writeTheme(path, 'nodie');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(parseConfig(readFileSync(path, 'utf8')).ui.theme).toBe('nodie');
  });
  it('refuses symlink targets and parent directories', () => {
    const { dir, path } = fixture();
    const actual = join(dir, 'actual.toml');
    writeFileSync(actual, '');
    symlinkSync(actual, path);
    expect(() => writeTheme(path, 'nodie')).toThrow();
    expect(readFileSync(actual, 'utf8')).toBe('');
    const link = join(dir, 'alias');
    symlinkSync(dir, link);
    expect(() => writeTheme(join(link, 'actual.toml'), 'nodie')).toThrow();
  });
  it('leaves the original untouched on validation failure', () => {
    const { dir, path } = fixture();
    writeFileSync(path, '# keep\n');
    expect(() => writeTheme(path, '../bad')).toThrow();
    expect(readFileSync(path, 'utf8')).toBe('# keep\n');
    expect(readdirSync(dir)).toEqual(['config.toml']);
  });
  it('writes the background atomically and keeps the file private', () => {
    const { path } = fixture();
    writeFileSync(path, '[ui]\ntheme = "nodie"\n', { mode: 0o600 });
    writeBackground(path, 'nebula');
    expect(parseConfig(readFileSync(path, 'utf8')).ui).toMatchObject({ theme: 'nodie', background: 'nebula' });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(() => writeBackground(path, 'beach')).toThrow('Invalid background');
  });
});


describe('browser config edits', () => {
  it('preserves legacy keys, comments, app overrides and HA addresses', () => {
    const source = '[ui] # keep\ndefaultBrowser = "edge"\n[[apps]]\nid="homeassistant"\ncatalogue="homeassistant"\nurl="https://ha.example.com"\nbrowser="brave"\n';
    const edited = editBrowser(source, 'chrome');
    expect(edited).toBe(source.replace('[ui] # keep', '[ui] # keep\nbrowser = "chrome"'));
    expect(parseConfig(edited).ui.browser).toBe('chrome');
    expect(parseConfig(edited).apps).toEqual(parseConfig(source).apps);
    expect(() => editBrowser(source, '/tmp/browser')).toThrow('Invalid browser');
  });
  it('writes browser using the atomic config writer', () => {
    const { path } = fixture();
    writeFileSync(path, '# keep\n[ui]\nbrowser="default" # choice\n', { mode: 0o600 });
    writeBrowser(path, 'vivaldi');
    expect(readFileSync(path, 'utf8')).toBe('# keep\n[ui]\nbrowser="vivaldi" # choice\n');
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe('wake_word config edits', () => {
  it('adds the line above the first [section], keeping everything else', () => {
    const source = '# my TV\nvoice_bar = true\n\n[ui] # keep\ntheme = "nodie"\n';
    const edited = editWakeWord(source, 'always');
    expect(edited).toBe(source.replace('[ui] # keep', 'wake_word = "always"\n\n[ui] # keep'));
    expect(parseConfig(edited)).toMatchObject({ wakeWord: 'always', voiceBar: true, ui: { theme: 'nodie' } });
    expect(parseConfig(editWakeWord('', 'off')).wakeWord).toBe('off');
    expect(parseConfig(editWakeWord(SEED_CONFIG, 'off')).wakeWord).toBe('off');
  });
  it('rewrites an existing line in place, with its comment', () => {
    const source = 'voice_bar = true\nwake_word = "home" # the sofa\n[ui]\ntheme = "nodie"\n';
    expect(editWakeWord(source, 'off')).toBe('voice_bar = true\nwake_word = "off" # the sofa\n[ui]\ntheme = "nodie"\n');
    expect(editWakeWord(editWakeWord(source, 'always'), 'home')).toBe(source);
    // Both of Settings' top-level keys in one file, by the same helper.
    const two = editEchoCancel(editWakeWord('[ui]\ntheme = "nodie"\n', 'always'), false);
    expect(parseConfig(two)).toMatchObject({ wakeWord: 'always', voiceEchoCancel: false, ui: { theme: 'nodie' } });
    expect(parseConfig(editWakeWord(two, 'off'))).toMatchObject({ wakeWord: 'off', voiceEchoCancel: false });
  });
  it('refuses anything but off, home or always, and a config that is already broken', () => {
    for (const value of ['on', 'Home', '', true, null, 'off"\nvoice_bar = false']) expect(() => editWakeWord('', value)).toThrow('Invalid wake word setting');
    expect(() => editWakeWord('wake_word = 3\n', 'off')).toThrow();
  });
  it('writes the file in place with its permissions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sofa-wake-'));
    const path = join(dir, 'config.toml');
    writeFileSync(path, '[ui]\ntheme = "nodie"\n', { mode: 0o600 });
    writeWakeWord(path, 'always');
    expect(readFileSync(path, 'utf8')).toBe('wake_word = "always"\n\n[ui]\ntheme = "nodie"\n');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('screen config edits', () => {
  it('sets the screen, keeps comments and other keys, and refuses unsafe names', () => {
    const source = '[ui] # keep\ntheme = "nodie"\n';
    const edited = editScreen(source, 'HDMI-A-1');
    expect(edited).toBe('[ui] # keep\nscreen = "HDMI-A-1"\ntheme = "nodie"\n');
    expect(parseConfig(edited).ui).toMatchObject({ screen: 'HDMI-A-1', theme: 'nodie' });
    expect(parseConfig(editScreen(edited, 'auto')).ui.screen).toBe('auto');
    expect(() => editScreen(source, 'HDMI"\nx = 1')).toThrow('Invalid screen');
    expect(() => editScreen(source, '')).toThrow('Invalid screen');
  });
  it('defaults to "auto"', () => expect(parseConfig('').ui.screen).toBe('auto'));
});

describe('echo cancelling (voice_echo_cancel)', () => {
  it('is written above the first [section], keeping everything else', () => {
    const source = '# mine\nvoice_bar = true\n\n[ui]\ntheme = "nodie" # keep\n\n[[apps]]\nid = "netflix"\ncatalogue = "netflix"\n';
    const off = editEchoCancel(source, false);
    expect(off).toBe(source.replace('[ui]', 'voice_echo_cancel = false\n\n[ui]'));
    expect(parseConfig(off)).toMatchObject({ voiceEchoCancel: false, voiceBar: true, ui: { theme: 'nodie' } });
    expect(editEchoCancel(off, true)).toBe(off.replace('voice_echo_cancel = false', 'voice_echo_cancel = true'));
    expect(editEchoCancel(off, false)).toBe(off);
  });
  it('changes the line that is there, with its comment, and works with no sections or an empty file', () => {
    expect(editEchoCancel('voice_echo_cancel=true # hears the TV otherwise\n[ui]\n', false)).toBe('voice_echo_cancel=false # hears the TV otherwise\n[ui]\n');
    expect(editEchoCancel('', false)).toBe('voice_echo_cancel = false\n');
    expect(editEchoCancel('voice_bar = false', false)).toBe('voice_bar = false\n\nvoice_echo_cancel = false\n');
    expect(editEchoCancel('a = 1\r\n[ui]\r\n'.replace('a = 1', 'voice_bar = true'), false)).toBe('voice_bar = true\r\nvoice_echo_cancel = false\r\n\r\n[ui]\r\n');
  });
  it('edits the seed config, leaving its commented example alone', () => {
    const edited = editEchoCancel(SEED_CONFIG, false);
    expect(parseConfig(edited).voiceEchoCancel).toBe(false);
    expect(edited).toContain('# voice_echo_cancel = false');
    expect(parseConfig(edited).apps).toEqual(parseConfig(SEED_CONFIG).apps);
  });
  it('refuses anything but true or false, and a layout it cannot edit safely', () => {
    expect(() => editEchoCancel('', 'false')).toThrow('Invalid echo cancelling choice');
    expect(() => editEchoCancel('', undefined)).toThrow('Invalid echo cancelling choice');
    // A key of [ui], not the top-level one: adding ours must not land inside a section.
    expect(parseConfig(editEchoCancel('[ui]\ntheme = "nodie"\n', false))).toMatchObject({ voiceEchoCancel: false, ui: { theme: 'nodie' } });
  });
  it('is saved atomically with the file’s permissions', () => {
    const { path } = fixture();
    writeFileSync(path, '[ui]\ntheme = "knowall"\n', { mode: 0o640 });
    chmodSync(path, 0o640);
    writeEchoCancel(path, false);
    expect(readFileSync(path, 'utf8')).toBe('voice_echo_cancel = false\n\n[ui]\ntheme = "knowall"\n');
    expect(statSync(path).mode & 0o777).toBe(0o640);
    expect(() => writeEchoCancel(path, 1)).toThrow('Invalid echo cancelling choice');
  });
});

describe('voice_transcripts config edits', () => {
  it('adds the key above the first section, keeping comments and other keys', () => {
    const source = '# mine\nvoice_bar = true\n\n[ui] # keep\ntheme = "nodie"\n';
    const edited = editVoiceTranscripts(source, 24);
    expect(edited).toBe(source.replace('[ui] # keep', 'voice_transcripts = 24\n\n[ui] # keep'));
    expect(parseConfig(edited)).toMatchObject({ voiceTranscriptHours: 24, voiceBar: true, ui: { theme: 'nodie' } });
    expect(parseConfig(editVoiceTranscripts('', 168)).voiceTranscriptHours).toBe(168);
    expect(parseConfig(editVoiceTranscripts(SEED_CONFIG, 24)).voiceTranscriptHours).toBe(24);
  });
  it('rewrites an existing value in place, a bad one included, and "off" is written as a string', () => {
    expect(editVoiceTranscripts('voice_transcripts = 24 # a day\n[ui]\n', 'off')).toBe('voice_transcripts = "off" # a day\n[ui]\n');
    expect(editVoiceTranscripts('voice_transcripts = "off"\n', 168)).toBe('voice_transcripts = 168\n');
    expect(editVoiceTranscripts('voice_transcripts = 999\n', 24)).toBe('voice_transcripts = 24\n');
    expect(editVoiceTranscripts('voice_transcripts = "nonsense"\n', 'off')).toBe('voice_transcripts = "off"\n');
    expect(editVoiceTranscripts('voice_transcripts = true\n', 24)).toBe('voice_transcripts = 24\n');
  });
  it('refuses anything but "off" or a whole number of hours from 1 to 168', () => {
    for (const value of ['on', 'Off', '24', 0, 169, -1, 24.5, Number.NaN, Number.POSITIVE_INFINITY, true, null, undefined, 'off"\nvoice_bar = false']) {
      expect(() => editVoiceTranscripts('', value), String(value)).toThrow('Invalid voice transcripts setting');
    }
    expect(validateVoiceTranscripts(1)).toBe(1);
    expect(validateVoiceTranscripts('off')).toBe('off');
  });
  it('writes the file in place with its permissions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sofa-transcripts-'));
    const path = join(dir, 'config.toml');
    writeFileSync(path, '[ui]\ntheme = "nodie"\n', { mode: 0o600 });
    writeVoiceTranscripts(path, 24);
    expect(readFileSync(path, 'utf8')).toBe('voice_transcripts = 24\n\n[ui]\ntheme = "nodie"\n');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('pauseWhenLeft of one [[apps]] entry (Menu → Keep playing when I leave)', () => {
  const source = [
    '# My apps',
    '[[apps]]',
    'id = "netflix"   # films',
    'catalogue = "netflix"',
    '',
    '[[apps]]',
    '# id = "tidal" (a comment, not this entry)',
    "id = 'sofa-podcasts'",
    'name = "Podcasts"',
    'type = "web"',
    'url = "https://podcasts.example.org/"',
    'pauseWhenLeft = false # keep listening',
    '',
    '[[apps]]',
    'id = "tidal"',
    'catalogue = "tidal"',
    '[apps.hotkeys]',
    'pause = "F7"',
    '',
  ].join('\n');

  it('rewrites an existing value in place, keeping its comment and everything else', () => {
    const edited = editAppPauseWhenLeft(source, 'sofa-podcasts', true);
    expect(edited).toBe(source.replace('pauseWhenLeft = false # keep listening', 'pauseWhenLeft = true # keep listening'));
    expect(parseConfig(edited).apps.find((a) => a.id === 'sofa-podcasts')?.pauseWhenLeft).toBe(true);
  });

  it('adds the key just under the entry’s id, above a sub-table, touching no other entry', () => {
    const edited = editAppPauseWhenLeft(source, 'tidal', true);
    expect(edited).toBe(source.replace('id = "tidal"\n', 'id = "tidal"\npauseWhenLeft = true\n'));
    const apps = parseConfig(edited).apps;
    expect(apps.find((a) => a.id === 'tidal')).toMatchObject({ pauseWhenLeft: true, hotkeys: { pause: 'F7' } });
    expect(apps.find((a) => a.id === 'netflix')?.pauseWhenLeft).toBeUndefined();
    expect(editAppPauseWhenLeft(source, 'netflix', false)).toBe(source.replace('id = "netflix"   # films\n', 'id = "netflix"   # films\npauseWhenLeft = false\n'));
  });

  it('always writes the value out, even the catalogue’s own default', () => {
    expect(editAppPauseWhenLeft(source, 'tidal', false)).toContain('id = "tidal"\npauseWhenLeft = false\n');
  });

  it('finds the key above the id, keeps indentation and CRLF', () => {
    const crlf = '[[apps]]\r\n  pauseWhenLeft = true\r\n  id = "tidal"\r\n  catalogue = "tidal"\r\n';
    expect(editAppPauseWhenLeft(crlf, 'tidal', false)).toBe(crlf.replace('pauseWhenLeft = true', 'pauseWhenLeft = false'));
    const indented = '[[apps]]\r\n  id = "tidal"\r\n  catalogue = "tidal"\r\n';
    expect(editAppPauseWhenLeft(indented, 'tidal', true)).toBe('[[apps]]\r\n  id = "tidal"\r\n  pauseWhenLeft = true\r\n  catalogue = "tidal"\r\n');
  });

  it('keeps each line’s own ending in a file that mixes LF and CRLF', () => {
    const mixed = '# LF line\n[[apps]]\r\nid = "tidal"\r\ncatalogue = "tidal"\n';
    expect(editAppPauseWhenLeft(mixed, 'tidal', true)).toBe('# LF line\n[[apps]]\r\nid = "tidal"\r\npauseWhenLeft = true\r\ncatalogue = "tidal"\n');
    const last = '[[apps]]\nid = "x"\ncatalogue = "netflix"\n[[apps]]\ncatalogue = "tidal"\nid = "tidal"';
    expect(editAppPauseWhenLeft(last, 'tidal', false)).toBe(`${last}\npauseWhenLeft = false`);
  });

  it('works on the seed config', () => {
    const edited = editAppPauseWhenLeft(SEED_CONFIG, 'tidal', true);
    expect(parseConfig(edited).apps.find((a) => a.id === 'tidal')?.pauseWhenLeft).toBe(true);
    expect(edited.split('\n').length).toBe(SEED_CONFIG.split('\n').length + 1);
  });

  it('refuses an app with no [[apps]] entry, odd TOML, a bad id or value, or a config that is already broken', () => {
    expect(() => editAppPauseWhenLeft(source, 'steam-220', true)).toThrow('no [[apps]] entry has that id');
    expect(() => editAppPauseWhenLeft('apps = [{ id = "tidal", catalogue = "tidal" }]\n', 'tidal', true)).toThrow('Cannot safely edit');
    expect(() => editAppPauseWhenLeft('[[apps]]\nid = "tidal" ; catalogue = "tidal"\n', 'tidal', true)).toThrow();
    expect(() => editAppPauseWhenLeft('[[apps]]\nid = """tidal"""\ncatalogue = "tidal"\n', 'tidal', true)).toThrow('Cannot safely edit');
    expect(() => editAppPauseWhenLeft(source, 'Tidal"', true)).toThrow('Invalid app id');
    expect(() => editAppPauseWhenLeft(source, 'tidal', 'no')).toThrow('Invalid pauseWhenLeft');
    expect(() => editAppPauseWhenLeft('[[apps]]\nid = "tidal"\n', 'tidal', true)).toThrow(); // already invalid: no catalogue or type
  });

  it('writes the file atomically, keeping its mode; a refused edit leaves it as it was', () => {
    const { dir, path } = fixture();
    writeFileSync(path, source, { mode: 0o600 });
    chmodSync(path, 0o640);
    writeAppPauseWhenLeft(path, 'tidal', true);
    expect(readFileSync(path, 'utf8')).toBe(source.replace('id = "tidal"\n', 'id = "tidal"\npauseWhenLeft = true\n'));
    expect(statSync(path).mode & 0o777).toBe(0o640);
    const before = readFileSync(path, 'utf8');
    expect(() => writeAppPauseWhenLeft(path, 'youtube', false)).toThrow();
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(readdirSync(dir)).toEqual(['config.toml']);
  });

  it('only while the file still gives the id the app the toggle was shown for (saved since, not yet reloaded)', () => {
    const film = '[[apps]]\nid = "film"\nname = "Film"\ntype = "web"\nurl = "https://film.example/"\n';
    const shownFor = launchIdentity(parseConfig(film).apps[0]!, 'default');
    expect(editAppPauseWhenLeft(film, 'film', false, shownFor)).toBe(film.replace('id = "film"\n', 'id = "film"\npauseWhenLeft = false\n'));
    expect(editAppPauseWhenLeft(film.replace('name = "Film"', 'name = "Films"'), 'film', false, shownFor)).toContain('pauseWhenLeft = false'); // only renamed
    const radio = film.replace('film.example', 'radio.example');
    expect(() => editAppPauseWhenLeft(radio, 'film', false, shownFor)).toThrow(SettingsChangedError);
    expect(() => editAppPauseWhenLeft(radio.replace('id = "film"', 'id = "radio"'), 'film', false, shownFor)).toThrow(SettingsChangedError); // gone
    // Hidden (shown again through Edit home screen): found as the Menu finds it.
    const hidden = film.replace('id = "film"\n', 'id = "film"\nhidden = true\n');
    expect(editAppPauseWhenLeft(hidden, 'film', false, shownFor)).toContain('pauseWhenLeft = false');
    expect(() => editAppPauseWhenLeft(hidden.replace('film.example', 'radio.example'), 'film', false, shownFor)).toThrow(SettingsChangedError);
    // Another browser for the same id: another app.
    const edge = '[[apps]]\nid = "web"\ncatalogue = "edge"\nbrowser = "edge"\n';
    const shownEdge = launchIdentity(parseConfig(edge).apps[0]!, 'default');
    expect(editAppPauseWhenLeft(edge, 'web', false, shownEdge)).toContain('pauseWhenLeft = false');
    expect(() => editAppPauseWhenLeft(edge.replace('browser = "edge"', 'browser = "brave"'), 'web', false, shownEdge)).toThrow(SettingsChangedError);
    // [ui].browser changed in the file: a web app without its own browser now runs in another one.
    const inEdge = `[ui]\nbrowser = "edge"\n\n${film}`;
    const shownInEdge = launchIdentity(parseConfig(inEdge).apps[0]!, 'edge');
    expect(editAppPauseWhenLeft(inEdge, 'film', false, shownInEdge)).toContain('pauseWhenLeft = false');
    expect(() => editAppPauseWhenLeft(inEdge.replace('browser = "edge"', 'browser = "brave"'), 'film', false, shownInEdge)).toThrow(SettingsChangedError);
    const { dir, path } = fixture();
    writeFileSync(path, radio);
    expect(() => writeAppPauseWhenLeft(path, 'film', false, shownFor)).toThrow(SettingsChangedError);
    expect(readFileSync(path, 'utf8')).toBe(radio);
    expect(readdirSync(dir)).toEqual(['config.toml']);
  });
});
