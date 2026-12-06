import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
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
  for (const file of ['Main.qml', 'theme.conf', 'components/PersonTile.qml', 'components/SofaField.qml', 'components/VirtualKeyboard.qml']) {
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
