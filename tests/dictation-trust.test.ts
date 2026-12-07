import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { DICTATION_PORT, dictationServiceTrust, judgeListeners, loopbackListenerUids, trustedServiceUid } from '../src/main/dictation-trust';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
import { X11_HELPER, X11PipWindows } from '../src/main/x11-pip';
import { stripDevCsp, productionCsp } from '../scripts/production-csp';

const HEADER = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
/** One row of /proc/net/tcp as the kernel prints it. Port 8100 is 1FA4. */
const row = (local: string, uid: number | string, state = '0A', n = 0) =>
  `   ${n}: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000 ${String(uid).padStart(5)}        0 4${n}123 1 0000000000000000 100 0 0 10 0\n`;
const row6 = (local: string, uid: number, state = '0A') =>
  `   0: ${local} 00000000000000000000000000000000:0000 ${state} 00000000:00000000 00:00000000 00000000 ${String(uid).padStart(5)}        0 51234 1 0000000000000000 100 0 0 10 0\n`;

const WHISPER = '0100007F:1FA4';
const TABLE = HEADER
  + row('3500007F:0035', 991, '0A', 0) // systemd-resolved on 127.0.0.53:53
  + row(WHISPER, 997, '0A', 1)
  + row('0100007F:9C40', 1000, '01', 2) // an established connection, not a listener
  + row('00000000:0016', 0, '0A', 3); // sshd

describe('reading /proc/net/tcp', () => {
  it('finds who listens on the dictation port, and nobody else', () => {
    expect(DICTATION_PORT).toBe(0x1fa4);
    expect(loopbackListenerUids(TABLE, 8100)).toEqual([997]);
    expect(loopbackListenerUids(TABLE, 22)).toEqual([0]);
    expect(loopbackListenerUids(TABLE, 53)).toEqual([]); // 127.0.0.53 is not where 127.0.0.1 arrives
    expect(loopbackListenerUids(TABLE, 40000)).toEqual([]); // connected, not listening
    expect(loopbackListenerUids('', 8100)).toEqual([]);
    expect(loopbackListenerUids(`${HEADER}nonsense\n\n   0: short\n`, 8100)).toEqual([]);
  });
  it('counts every address a connection to 127.0.0.1 can reach', () => {
    expect(loopbackListenerUids(row('00000000:1FA4', 1001), 8100)).toEqual([1001]); // 0.0.0.0
    expect(loopbackListenerUids(row('0100007f:1fa4', 1001, '0a'), 8100)).toEqual([1001]); // lower case
    expect(loopbackListenerUids(row6(`${'0'.repeat(32)}:1FA4`, 1001), 8100)).toEqual([1001]); // ::
    expect(loopbackListenerUids(row6('0000000000000000FFFF00000100007F:1FA4', 1001), 8100)).toEqual([1001]); // ::ffff:127.0.0.1
    expect(loopbackListenerUids(row6('00000000000000000000000001000000:1FA4', 1001), 8100)).toEqual([]); // ::1 only
    expect(loopbackListenerUids(row('0A00A8C0:1FA4', 1001), 8100)).toEqual([]); // 192.168.0.10 only
  });
  it('treats a row whose owner cannot be read as a listener nobody trusts', () => {
    expect(loopbackListenerUids(row(WHISPER, 'x'), 8100)).toEqual([-1]);
    expect(judgeListeners([row(WHISPER, 'x')], 8100, 1000)).toEqual({ ok: false, reason: 'untrusted', uid: -1 });
  });
});

describe('who may run the speech service', () => {
  it('by default: ourselves, root and system accounts, never another person', () => {
    expect(trustedServiceUid(1000, 1000)).toBe(true);
    expect(trustedServiceUid(0, 1000)).toBe(true);
    expect(trustedServiceUid(997, 1000)).toBe(true);
    expect(trustedServiceUid(999, 1000)).toBe(true);
    expect(trustedServiceUid(1001, 1000)).toBe(false);
    expect(trustedServiceUid(65534, 1000)).toBe(false); // nobody
    expect(trustedServiceUid(-1, 1000)).toBe(false);
    expect(trustedServiceUid(Number.NaN, 1000)).toBe(false);
  });
  it('with dictation_service_uid: ourselves, root and that account only', () => {
    expect(trustedServiceUid(1002, 1000, 1002)).toBe(true);
    expect(trustedServiceUid(1000, 1000, 1002)).toBe(true);
    expect(trustedServiceUid(0, 1000, 1002)).toBe(true);
    expect(trustedServiceUid(1001, 1000, 1002)).toBe(false);
    expect(trustedServiceUid(997, 1000, 1002)).toBe(false);
  });
  it('judges the listeners together: one stranger is enough to refuse', () => {
    expect(judgeListeners([TABLE, ''], 8100, 1000)).toEqual({ ok: true });
    expect(judgeListeners([HEADER, ''], 8100, 1000)).toEqual({ ok: false, reason: 'absent' });
    expect(judgeListeners([row(WHISPER, 1001)], 8100, 1000)).toEqual({ ok: false, reason: 'untrusted', uid: 1001 });
    expect(judgeListeners([row(WHISPER, 1001)], 8100, 1000, 1001)).toEqual({ ok: true });
    expect(judgeListeners([row(WHISPER, 997), row6(`${'0'.repeat(32)}:1FA4`, 1001)], 8100, 1000)).toEqual({ ok: false, reason: 'untrusted', uid: 1001 });
  });
  it('reads both socket tables, and refuses when they cannot be read', async () => {
    const read = vi.fn(async (path: string) => (path.endsWith('tcp6') ? row6(`${'0'.repeat(32)}:1FA4`, 1001) : TABLE));
    expect(await dictationServiceTrust(undefined, read, 1000)).toEqual({ ok: false, reason: 'untrusted', uid: 1001 });
    expect(read.mock.calls.map(([path]) => path)).toEqual(['/proc/net/tcp', '/proc/net/tcp6']);
    const noV6 = async (path: string) => { if (path.endsWith('tcp6')) throw Object.assign(new Error('gone'), { code: 'ENOENT' }); return TABLE; };
    expect(await dictationServiceTrust(undefined, noV6, 1000)).toEqual({ ok: true });
    const denied = async (path: string) => { if (path.endsWith('tcp6')) throw Object.assign(new Error('no'), { code: 'EACCES' }); return TABLE; };
    expect(await dictationServiceTrust(undefined, denied, 1000)).toEqual({ ok: false, reason: 'unreadable' });
    expect(await dictationServiceTrust(undefined, async () => { throw new Error('no /proc'); }, 1000)).toEqual({ ok: false, reason: 'unreadable' });
  });
  it('reads dictation_service_uid from the config', () => {
    expect(parseConfig('').dictationServiceUid).toBeUndefined();
    expect(parseConfig(SEED_CONFIG).dictationServiceUid).toBeUndefined();
    expect(parseConfig('dictation_service_uid = 1001').dictationServiceUid).toBe(1001);
    expect(parseConfig(SEED_CONFIG.replace('# dictation_service_uid = 1001', 'dictation_service_uid = 1001')).dictationServiceUid).toBe(1001);
    expect(() => parseConfig('dictation_service_uid = "whisper"')).toThrow(/dictation_service_uid/);
    expect(() => parseConfig('dictation_service_uid = -1')).toThrow(/dictation_service_uid/);
    expect(() => parseConfig('dictation_service_uid = 1.5')).toThrow(/dictation_service_uid/);
  });
});

describe('the screen-in-screen window helper', () => {
  it('runs python isolated (-I), like every other helper', async () => {
    const calls: unknown[][] = [];
    vi.resetModules();
    vi.doMock('node:child_process', () => ({
      execFile: (file: string, args: string[], _options: unknown, done: (error: Error | null, stdout: string) => void) => {
        calls.push([file, ...args]);
        queueMicrotask(() => done(null, '{}'));
        return { stdin: { end: () => undefined, on: () => undefined } };
      },
    }));
    const fresh = await import('../src/main/x11-pip');
    await new fresh.X11PipWindows({} as ConstructorParameters<typeof X11PipWindows>[0]).snapshot('123');
    vi.doUnmock('node:child_process');
    expect(calls).toEqual([['python3', '-I', '-c', X11_HELPER]]);
  });
});

describe('the built page’s Content-Security-Policy', () => {
  const html = readFileSync('src/renderer/index.html', 'utf8');
  it('loses the dev server’s socket and keeps the rest', () => {
    expect(html).toContain("connect-src 'self' ws://localhost:*;"); // what `npm run dev` needs
    const built = stripDevCsp(html);
    expect(built).toContain("connect-src 'self'; object-src 'none'");
    expect(built).not.toMatch(/wss?:/);
    expect(built).not.toContain('localhost');
    expect(stripDevCsp("connect-src 'self' ws://localhost:5173 wss://localhost\"")).toBe("connect-src 'self'\"");
  });
  it('is only applied to builds, and refuses a page that still allows a socket', () => {
    const plugin = productionCsp();
    expect(plugin.apply).toBe('build');
    const { handler } = plugin.transformIndexHtml as { handler: (html: string) => string };
    expect(handler(html)).toBe(stripDevCsp(html));
    expect(() => handler(html.replace('ws://localhost:*', 'ws://example.com'))).toThrow(/WebSocket/);
  });
});
