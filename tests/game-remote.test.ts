import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gameRemoteDir, launchArgv, usesGameRemote } from '../src/main/argv';
import { ConfigError, parseConfig } from '../src/main/config';
import { gameRemoteSettings, writeGameRemote } from '../src/main/game-remote';
import { prepareRemoteProfile } from '../src/main/browser-profile';

const edge = { id: 'edge' as const, binary: '/usr/bin/microsoft-edge-stable' };
const chrome = { id: 'chrome' as const, binary: '/usr/bin/google-chrome' };
const app = (toml: string) => parseConfig(toml).apps[0]!;
const game = (extra = '') => app(`[[apps]]\nid = "zappers"\ntype = "web"\ngroup = "games"\nurl = "https://zappers.example/"\n${extra}`);

const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'sofa-game-remote-')); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('games remote helper: launch', () => {
  it('loads the game\'s own copy of the helper into a web game\'s profile, the other flags unchanged', () => {
    const [file, args] = launchArgv(game(), { dataDir: '/d', browser: edge, browserExtensionPath: '/r/browser-remote' });
    expect(file).toBe('/usr/bin/microsoft-edge-stable');
    expect(args).toEqual([
      '--user-data-dir=/d/profiles/zappers',
      '--class=sofa-zappers',
      '--app=https://zappers.example/',
      '--start-fullscreen',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-session-crashed-bubble',
      // Closing the game's window must end its browser (and its sound).
      '--disable-background-mode',
      '--ozone-platform=x11',
      '--load-extension=/d/game-remote/zappers',
    ]);
    expect(gameRemoteDir('zappers', '/d')).toBe('/d/game-remote/zappers');
  });
  it('is for web games only: not other web apps, desktop games or the full browser', () => {
    const opts = { dataDir: '/d', browser: edge, browserExtensionPath: '/r/browser-remote' };
    for (const toml of [
      '[[apps]]\nid = "netflix"\ncatalogue = "netflix"',
      '[[apps]]\nid = "site"\ntype = "web"\nurl = "https://site.example/"',
      '[[apps]]\nid = "roblox"\ncatalogue = "roblox"',
      '[[apps]]\nid = "edge"\ncatalogue = "edge"\ngroup = "games"',
    ]) {
      const a = app(toml);
      expect(usesGameRemote(a)).toBe(false);
      expect(launchArgv(a, opts)[1].join(' ')).not.toContain('game-remote');
    }
    expect(usesGameRemote(game())).toBe(true);
  });
  it('a web game that also has remote navigation gets both extensions, comma-separated (Chromium\'s list)', () => {
    const [, args] = launchArgv(game('remoteNavigation = true'), { dataDir: '/d', browser: edge, browserExtensionPath: '/r/browser-remote' });
    expect(args.filter((a) => a.startsWith('--load-extension'))).toEqual(['--load-extension=/r/browser-remote,/d/game-remote/zappers']);
  });
  it('Chrome gets its switch to honour --load-extension; a data dir with a comma can\'t be listed, so is left out', () => {
    const [, args] = launchArgv(game(), { dataDir: '/d', browser: chrome });
    expect(args).toContain('--disable-features=DisableLoadExtensionCommandLineSwitch');
    expect(args).toContain('--load-extension=/d/game-remote/zappers');
    const [, comma] = launchArgv(game(), { dataDir: '/a,b', browser: edge });
    expect(comma.some((a) => a.startsWith('--load-extension'))).toBe(false);
  });
});

describe('games remote helper: okKey', () => {
  it('is "Enter" or "Space" on a web game; unset means Enter', () => {
    expect(game('okKey = "Space"').okKey).toBe('Space');
    expect(game('okKey = "Enter"').okKey).toBe('Enter');
    expect(game().okKey).toBeUndefined();
  });
  it('rejects anything else', () => {
    expect(() => game('okKey = "space"')).toThrow(ConfigError);
    expect(() => game('okKey = "Return"')).toThrow(/okKey/);
    expect(() => game('okKey = true')).toThrow(ConfigError);
  });
  it('is dropped where the games helper doesn\'t run (it would do nothing there)', () => {
    expect(app('[[apps]]\nid = "site"\ntype = "web"\nurl = "https://site.example/"\nokKey = "Space"').okKey).toBeUndefined();
  });
  it('reaches the page only through the copy\'s settings.js', () => {
    expect(gameRemoteSettings('Space')).toContain('window.__sofaGameRemote = {"okKey":"Space"};');
    expect(gameRemoteSettings(undefined)).toContain('{"okKey":"Enter"}');
    expect(gameRemoteSettings('nonsense' as never)).toContain('{"okKey":"Enter"}');
  });
  it('writes each game a private copy of the shipped helper with its okKey, and rewrites only what changed', () => {
    const data = temp();
    const dir = gameRemoteDir('pallasite', data);
    writeGameRemote(dir, 'resources/game-remote', 'Space');
    expect(readdirSync(dir).sort()).toEqual(['game-remote.js', 'manifest.json', 'settings.js']);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(dir, 'game-remote.js'), 'utf8')).toBe(readFileSync('resources/game-remote/game-remote.js', 'utf8'));
    expect(readFileSync(join(dir, 'settings.js'), 'utf8')).toBe(gameRemoteSettings('Space'));
    const before = statSync(join(dir, 'manifest.json')).mtimeMs;
    writeGameRemote(dir, 'resources/game-remote', undefined); // okKey taken out of config.toml
    expect(readFileSync(join(dir, 'settings.js'), 'utf8')).toBe(gameRemoteSettings('Enter'));
    expect(statSync(join(dir, 'manifest.json')).mtimeMs).toBe(before);
    expect(readdirSync(dir).sort()).toEqual(['game-remote.js', 'manifest.json', 'settings.js']); // no temp files left
  });
});

describe('games remote helper: the shipped extension', () => {
  const manifest = JSON.parse(readFileSync('resources/game-remote/manifest.json', 'utf8'));
  it('runs settings.js then game-remote.js in the page\'s world at document start, on any site', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('Sofa game remote');
    expect(manifest.permissions).toBeUndefined();
    expect(manifest.content_scripts).toEqual([expect.objectContaining({
      matches: ['https://*/*', 'http://*/*'], js: ['settings.js', 'game-remote.js'], world: 'MAIN', run_at: 'document_start',
    })]);
  });
  it('is packaged next to the streaming extension', () => {
    expect(readFileSync('electron-builder.yml', 'utf8')).toMatch(/- from: resources\/game-remote\n\s+to: game-remote/);
  });
  it('is prepared (and kept) in the game\'s profile alongside the streaming one', () => {
    const profile = temp();
    mkdirSync(join(profile, 'Default'));
    const old = join(profile, 'old-copy');
    mkdirSync(old);
    writeFileSync(join(old, 'manifest.json'), JSON.stringify({ name: 'Sofa game remote' }));
    const remote = join(profile, 'remote'), copy = join(profile, 'copy');
    writeFileSync(join(profile, 'Default/Preferences'), JSON.stringify({ extensions: { ui: { developer_mode: true }, settings: { a: { path: remote }, b: { path: copy }, c: { path: old } } } }));
    prepareRemoteProfile(profile, [remote, copy]);
    expect(JSON.parse(readFileSync(join(profile, 'Default/Preferences'), 'utf8')).extensions.settings).toEqual({ a: { path: remote }, b: { path: copy } });
  });
  it('is written before each web game starts, from the shipped copy', () => {
    const main = readFileSync('src/main/index.ts', 'utf8');
    expect(main).toContain('writeGameRemote(dir, gameRemoteSource, a.okKey);');
    expect(main).toContain("join(process.resourcesPath, 'game-remote')");
  });
});
