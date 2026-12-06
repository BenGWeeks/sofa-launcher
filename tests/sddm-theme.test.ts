import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DEFAULT_BUTTONS } from '../src/main/config';

const root = join(__dirname, '..');
const theme = join(root, 'sddm-theme', 'sofa');
const pictures = join(root, 'src', 'renderer', 'src', 'assets', 'backgrounds');
const main = readFileSync(join(theme, 'Main.qml'), 'utf8');

function ini(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Za-z-]+)=(.*)$/.exec(line.trim());
    if (m?.[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2];
  }
  return out;
}

it('declares a Sofa SDDM theme with its main script and config', () => {
  const meta = ini(join(theme, 'metadata.desktop'));
  expect(meta['Theme-Id']).toBe('sofa');
  expect(meta.MainScript).toBe('Main.qml');
  expect(meta.ConfigFile).toBe('theme.conf');
  for (const file of ['Main.qml', 'theme.conf', 'components/PersonTile.qml', 'components/SofaField.qml', 'components/RemoteKeyboard.qml', ...['back', 'input', 'power', 'up', 'down', 'left', 'right'].map(icon => `icons/${icon}.svg`)]) {
    expect(existsSync(join(theme, file)), file).toBe(true);
  }
});

it('uses one of Sofa\'s own backdrops, through a link to the app\'s pictures', () => {
  expect(realpathSync(join(theme, 'backgrounds'))).toBe(realpathSync(pictures));
  const background = ini(join(theme, 'theme.conf')).background ?? '';
  expect(background).toMatch(/^backgrounds\/[a-z0-9-]+\.jpg$/);
  expect(readdirSync(pictures)).toContain(background.replace('backgrounds/', ''));
});

it('answers the same remote keys as the launcher', () => {
  for (const action of ['back', 'home', 'power', 'input'] as const) {
    expect(main, action).toContain(`"${DEFAULT_BUTTONS[action]}"`);
  }
  // OK is Enter and the number keys pick a person / type the password.
  expect(main).toContain('Qt.Key_Return');
  expect(main).toContain('Qt.Key_1');
});

it('never turns on automatic login', () => {
  const script = readFileSync(join(root, 'scripts', 'install-sddm-theme.sh'), 'utf8');
  expect(script).not.toMatch(/^\s*echo\s+["']?\[Autologin\]/m);
  expect(script).not.toMatch(/^\s*echo\s+["']?User=/m);
});

it('has an installer that parses', () => {
  expect(() => execFileSync('bash', ['-n', join(root, 'scripts', 'install-sddm-theme.sh')])).not.toThrow();
});

// Runs the installer against a temporary folder instead of /usr and /etc (SOFA_SDDM_TEST_ROOT).
function install(args: string[], root: string): { ok: boolean; out: string } {
  try {
    const out = execFileSync('bash', [join(__dirname, '..', 'scripts', 'install-sddm-theme.sh'), ...args], {
      env: { ...process.env, SOFA_SDDM_TEST_ROOT: root },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, out };
  } catch (e) {
    return { ok: false, out: String((e as { stderr?: string }).stderr ?? e) };
  }
}

function withRoot(test: (root: string, conf: () => string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'sofa-sddm-'));
  try {
    test(dir, () => readFileSync(join(dir, 'etc', 'sddm.conf.d', 'zz-sofa-theme.conf'), 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it('refuses a --hide-users value that would add lines to the config', () => {
  withRoot((dir) => {
    for (const bad of ['root\n[Autologin]\nUser=root', 'root,', ',root', 'root,,daemon', 'root daemon', 'Root']) {
      const result = install(['--hide-users', bad], dir);
      expect(result.ok, JSON.stringify(bad)).toBe(false);
      expect(existsSync(join(dir, 'etc', 'sddm.conf.d', 'zz-sofa-theme.conf')), JSON.stringify(bad)).toBe(false);
    }
  });
});

it('keeps the hidden accounts when run again, unless told otherwise', () => {
  withRoot((dir, conf) => {
    expect(install(['--hide-users', 'root,daemon'], dir).ok).toBe(true);
    expect(conf()).toContain('HideUsers=root,daemon\n');
    expect(conf()).toContain('Current=sofa');
    // SDDM's default input method pops up Qt's keyboard over the password box.
    expect(conf()).toMatch(/^\[General\]\n(#.*\n)*InputMethod=\n/m);
    expect(conf()).not.toContain('[Autologin]');
    expect(existsSync(join(dir, 'usr', 'share', 'sddm', 'themes', 'sofa', 'Main.qml'))).toBe(true);
    expect(existsSync(join(dir, 'usr', 'share', 'sddm', 'themes', 'sofa', 'preview.png'))).toBe(true);

    expect(install(['--appearance', 'nodie'], dir).ok).toBe(true);
    expect(conf()).toContain('HideUsers=root,daemon\n');

    expect(install(['--hide-users', ''], dir).ok).toBe(true);
    expect(conf()).not.toContain('HideUsers');
  });
});

it('draws the hint bar with the launcher\'s remote icons', () => {
  const icons = readFileSync(join(root, 'src', 'renderer', 'src', 'lib', 'RemoteIcon.svelte'), 'utf8');
  for (const name of ['back', 'input', 'power', 'up', 'down', 'left', 'right']) {
    const svg = readFileSync(join(theme, 'icons', `${name}.svg`), 'utf8');
    const d = /d="([^"]+)"/.exec(svg)?.[1];
    // Same path as the launcher's icon, so the two always look alike.
    expect(icons, name).toContain(`'${d}'`);
  }
});
