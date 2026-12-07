import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { LEGACY_AUTOSTART_ENTRY, SERVICE_MARKER, autostartDesktopEntry, serviceUnit, userSetupPaths, userUnitPaths } from '../src/main/usersetup';
import { setupUser } from '../src/main/usersetup-io';

const homes: string[] = [];
function home(): string {
  const path = mkdtempSync(join(process.cwd(), '.usersetup-test-'));
  homes.push(path);
  return path;
}
afterEach(() => { for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe('user setup plans', () => {
  it('builds the fixed desktop entry', () => {
    expect(autostartDesktopEntry()).toBe('[Desktop Entry]\nType=Application\nName=Sofa Launcher\nExec=sh -c "systemctl --user import-environment DISPLAY XAUTHORITY XDG_SESSION_ID XDG_SEAT_PATH XDG_SESSION_PATH XDG_CURRENT_DESKTOP 2>/dev/null; systemctl --user reset-failed sofa-launcher.service 2>/dev/null; systemctl --user start sofa-launcher.service || exec /usr/bin/sofa-launcher"\nX-GNOME-Autostart-enabled=true\nNoDisplay=false\n');
    expect(LEGACY_AUTOSTART_ENTRY).toContain('\nExec=/usr/bin/sofa-launcher\n');
  });
  it('builds a unit that restarts after a crash, a limited number of times, and spares the opened apps', () => {
    const unit = serviceUnit();
    expect(unit.startsWith(`${SERVICE_MARKER}\n`)).toBe(true);
    for (const line of ['PartOf=graphical-session.target', 'StartLimitIntervalSec=300', 'StartLimitBurst=5', 'ExecStart=/opt/sofa-launcher/sofa-launcher', 'Environment=SOFA_SUPERVISED=1', 'Restart=on-failure', 'RestartSec=2', 'KillMode=process', 'OOMPolicy=continue']) {
      expect(unit.split('\n')).toContain(line);
    }
    // Start limits belong to [Unit]; systemd ignores them in [Service].
    expect(unit.indexOf('StartLimitBurst')).toBeLessThan(unit.indexOf('[Service]'));
    expect(userUnitPaths('/home/tv')).toEqual({ directory: '/home/tv/.config/systemd/user', file: '/home/tv/.config/systemd/user/sofa-launcher.service' });
  });
  it('resolves the user autostart path including spaces', () => {
    expect(userSetupPaths('/home/TV User')).toEqual({ directory: '/home/TV User/.config/autostart', file: '/home/TV User/.config/autostart/sofa-launcher.desktop' });
    expect(() => userSetupPaths('relative')).toThrow('absolute');
  });
});
describe('user setup filesystem boundary', () => {
  it('creates directories and file, preserves an existing file, and undoes idempotently', () => {
    const root = home();
    const { file } = userSetupPaths(root);
    expect(setupUser(root)).toContain('Created:');
    expect(readFileSync(file, 'utf8')).toBe(autostartDesktopEntry());
    writeFileSync(file, 'custom');
    expect(setupUser(root)).toContain('unchanged');
    expect(readFileSync(file, 'utf8')).toBe('custom');
    expect(setupUser(root, true)).toContain('Removed:');
    expect(existsSync(file)).toBe(false);
    expect(setupUser(root, true)).toContain('Already absent:');
  });
  it('writes the unit, replaces the autostart entry of an earlier version, and keeps a unit it did not write', () => {
    const root = home();
    const { file, directory } = userSetupPaths(root);
    const unit = userUnitPaths(root).file;
    mkdirSync(directory, { recursive: true });
    writeFileSync(file, LEGACY_AUTOSTART_ENTRY);
    const first = setupUser(root);
    expect(first).toContain(`Created: ${unit}`);
    expect(first).toContain(`Updated: ${file}`);
    expect(readFileSync(unit, 'utf8')).toBe(serviceUnit());
    expect(readFileSync(file, 'utf8')).toBe(autostartDesktopEntry());
    expect(setupUser(root).match(/Already up to date/g)).toHaveLength(2);
    // An older unit of ours is brought up to date; someone else's is left alone, also by undo.
    writeFileSync(unit, `${SERVICE_MARKER}\n[Service]\nExecStart=/old\n`);
    expect(setupUser(root)).toContain(`Updated: ${unit}`);
    expect(readFileSync(unit, 'utf8')).toBe(serviceUnit());
    writeFileSync(unit, '[Service]\nExecStart=/mine\n');
    expect(setupUser(root)).toContain(`Already exists (unchanged): ${unit}`);
    expect(setupUser(root, true)).toContain(`Not written by Sofa (unchanged): ${unit}`);
    expect(readFileSync(unit, 'utf8')).toBe('[Service]\nExecStart=/mine\n');
    expect(existsSync(file)).toBe(false);
  });
  it('undo removes the unit it wrote', () => {
    const root = home();
    setupUser(root);
    expect(setupUser(root, true)).toContain(`Removed: ${userUnitPaths(root).file}`);
    expect(existsSync(userUnitPaths(root).file)).toBe(false);
  });
  it('does not follow a symlink in place of the unit', () => {
    const root = home();
    const unit = userUnitPaths(root);
    mkdirSync(unit.directory, { recursive: true });
    writeFileSync(join(root, 'sentinel'), 'untouched');
    symlinkSync(join(root, 'sentinel'), unit.file);
    expect(() => setupUser(root)).toThrow();
    expect(() => setupUser(root, true)).toThrow();
    expect(readFileSync(join(root, 'sentinel'), 'utf8')).toBe('untouched');
  });
  it('undo does not create missing directories', () => {
    const root = home();
    expect(setupUser(root, true)).toContain('Already absent:');
    expect(existsSync(join(root, '.config'))).toBe(false);
  });
  it.each(['home', '.config', 'autostart', 'file'])('does not follow a symlink at %s', (where) => {
    const root = home();
    const target = join(root, 'target');
    mkdirSync(target);
    let testHome = root;
    if (where === 'home') { testHome = join(root, 'link'); symlinkSync(target, testHome); }
    else if (where === '.config') symlinkSync(target, join(root, '.config'));
    else {
      mkdirSync(join(root, '.config'));
      if (where === 'autostart') symlinkSync(target, join(root, '.config/autostart'));
      else {
        mkdirSync(join(root, '.config/autostart'));
        writeFileSync(join(target, 'sentinel'), 'untouched');
        symlinkSync(join(target, 'sentinel'), userSetupPaths(root).file);
      }
    }
    expect(() => setupUser(testHome)).toThrow();
    if (where === 'file') {
      expect(setupUser(root, true)).toContain('Removed:');
      expect(readFileSync(join(target, 'sentinel'), 'utf8')).toBe('untouched');
    } else expect(() => setupUser(testHome, true)).toThrow();
    expect(existsSync(join(target, 'sofa-launcher.desktop'))).toBe(false);
  });
});
