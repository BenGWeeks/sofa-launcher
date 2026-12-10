import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { gameRemoteDir, launchArgv, usesGameRemote, withoutExtensions } from '../src/main/argv';
import { AppManager } from '../src/main/apps';
import { FakeWindowManager } from '../src/main/windows';
import { prepareWebAppProfile } from '../src/main/web-app-profile';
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
    expect(gameRemoteSettings({ okKey: 'Space' })).toContain('window.__sofaGameRemote = {"okKey":"Space","menuHelper":true};');
    expect(gameRemoteSettings()).toContain('{"okKey":"Enter","menuHelper":true}');
    expect(gameRemoteSettings({ okKey: 'nonsense' as never })).toContain('{"okKey":"Enter","menuHelper":true}');
    expect(gameRemoteSettings({ menuHelper: false })).toContain('{"okKey":"Enter","menuHelper":false}');
  });
  it('writes each game a private copy of the shipped helper with its okKey, and rewrites only what changed', () => {
    const data = temp();
    const dir = gameRemoteDir('pallasite', data);
    writeGameRemote(dir, 'resources/game-remote', { okKey: 'Space' });
    expect(readdirSync(dir).sort()).toEqual(['game-remote.js', 'manifest.json', 'settings.js']);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(dir, 'game-remote.js'), 'utf8')).toBe(readFileSync('resources/game-remote/game-remote.js', 'utf8'));
    expect(readFileSync(join(dir, 'settings.js'), 'utf8')).toBe(gameRemoteSettings({ okKey: 'Space' }));
    const before = statSync(join(dir, 'manifest.json')).mtimeMs;
    writeGameRemote(dir, 'resources/game-remote'); // okKey taken out of config.toml
    expect(readFileSync(join(dir, 'settings.js'), 'utf8')).toBe(gameRemoteSettings({ okKey: 'Enter' }));
    expect(statSync(join(dir, 'manifest.json')).mtimeMs).toBe(before);
    expect(readdirSync(dir).sort()).toEqual(['game-remote.js', 'manifest.json', 'settings.js']); // no temp files left
  });
});

describe('games remote helper: menuHelper', () => {
  it('is on unless a web game sets menuHelper = false; anything but a boolean is rejected', () => {
    expect(game('menuHelper = false').menuHelper).toBe(false);
    expect(game('menuHelper = true').menuHelper).toBeUndefined();
    expect(game().menuHelper).toBeUndefined();
    expect(() => game('menuHelper = "off"')).toThrow(/menuHelper/);
    expect(app('[[apps]]\nid = "site"\ntype = "web"\nurl = "https://site.example/"\nmenuHelper = false').menuHelper).toBeUndefined();
  });
  it('reaches the game\'s copy', () => {
    const data = temp();
    const shipped = { dataDir: data, remoteExtensionPath: '/r/browser-remote', gameRemoteSource: 'resources/game-remote' };
    prepareWebAppProfile(game('menuHelper = false\nokKey = "Space"'), 'edge', shipped, () => undefined);
    expect(readFileSync(join(gameRemoteDir('zappers', data), 'settings.js'), 'utf8')).toContain('{"okKey":"Space","menuHelper":false}');
  });
});

describe('games remote helper: preparing the profile (fails open)', () => {
  const setup = () => {
    const data = temp();
    return { data, paths: { dataDir: data, remoteExtensionPath: join(data, 'browser-remote'), gameRemoteSource: 'resources/game-remote' } };
  };
  it('writes the game\'s copy and enables it in the game\'s profile before it starts', () => {
    const { data, paths } = setup();
    const lines: string[] = [];
    expect(prepareWebAppProfile(game('okKey = "Space"'), 'edge', paths, (l) => lines.push(l))).toEqual([]);
    expect(readFileSync(join(data, 'game-remote/zappers/settings.js'), 'utf8')).toContain('"okKey":"Space"');
    expect(JSON.parse(readFileSync(join(data, 'profiles/zappers/Default/Preferences'), 'utf8')).extensions.ui.developer_mode).toBe(true);
    expect(lines).toEqual([]);
  });
  it('starts the game without the helper, and says so, when its copy can\'t be written', () => {
    const { data, paths } = setup();
    const lines: string[] = [];
    const missing = { ...paths, gameRemoteSource: join(data, 'no-such-folder') };
    expect(prepareWebAppProfile(game(), 'edge', missing, (l) => lines.push(l))).toEqual([gameRemoteDir('zappers', data)]);
    expect(lines).toEqual([expect.stringMatching(/^Open: zappers: games remote helper not loaded \(couldn't write its copy: /)]);
  });
  it('starts the game without the helper when the game\'s profile can\'t be prepared', () => {
    const { data, paths } = setup();
    mkdirSync(join(data, 'profiles/zappers/Default'), { recursive: true });
    writeFileSync(join(data, 'profiles/zappers/Default/Preferences'), '[]'); // not preferences
    const lines: string[] = [];
    expect(prepareWebAppProfile(game(), 'edge', paths, (l) => lines.push(l))).toEqual([gameRemoteDir('zappers', data)]);
    expect(lines).toEqual(['Open: zappers: games remote helper not loaded (Invalid browser preferences)']);
  });
  it('still refuses to start a streaming app whose profile can\'t be prepared, as before', () => {
    const { data, paths } = setup();
    mkdirSync(join(data, 'profiles/netflix/Default'), { recursive: true });
    writeFileSync(join(data, 'profiles/netflix/Default/Preferences'), '[]');
    expect(() => prepareWebAppProfile(app('[[apps]]\nid = "netflix"\ncatalogue = "netflix"'), 'edge', paths)).toThrow('Invalid browser preferences');
    expect(prepareWebAppProfile(app('[[apps]]\nid = "site"\ntype = "web"\nurl = "https://site.example/"'), 'edge', paths)).toEqual([]); // no extension: nothing to do
  });
  it('drops an unprepared folder from --load-extension, keeping the rest', () => {
    const args = ['--app=https://x.example/', '--load-extension=/r/browser-remote,/d/game-remote/x', '--ozone-platform=x11'];
    expect(withoutExtensions(args, ['/d/game-remote/x'])).toEqual(['--app=https://x.example/', '--load-extension=/r/browser-remote', '--ozone-platform=x11']);
    expect(withoutExtensions(['--load-extension=/d/game-remote/x'], ['/d/game-remote/x'])).toEqual([]);
  });
  it('AppManager launches the game anyway, without the helper it couldn\'t prepare', async () => {
    const spawned: string[][] = [];
    const mgr = new AppManager([game()], new FakeWindowManager(), {
      dataDir: '/d', browserFor: () => edge, isExecutable: () => true,
      prepareWebApp: () => ['/d/game-remote/zappers'],
      spawner: (_file, args) => { spawned.push(args); return { pid: 1, kill: vi.fn(), once: vi.fn(), unref: vi.fn() } as never; },
    });
    void mgr.open('zappers');
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    expect(spawned[0]!.some((a) => a.startsWith('--load-extension'))).toBe(false);
    expect(spawned[0]).toContain('--app=https://zappers.example/');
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
});
