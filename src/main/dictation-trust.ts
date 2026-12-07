/**
 * Who is listening on the dictation port. The speech service (Whisper, 127.0.0.1:8100) is not
 * ours and has no login of its own: anyone on this PC may listen on that port while it is down.
 * Another account whose session is still alive (switch account) could then be sent what the
 * microphone heard, and answer with words to type. So before a recording goes out, and again
 * before the answer is used, the listening socket must belong to an account we trust.
 *
 * The kernel's socket table (/proc/net/tcp, /proc/net/tcp6) names the owner of every listener.
 */
import { readFile } from 'node:fs/promises';

export const DICTATION_PORT = 8100;
/** Accounts below this are the system's own (services); people start here. */
const FIRST_PERSON_UID = 1000;
const LISTEN = '0A';

/** Local addresses a connection to 127.0.0.1 can arrive at, as /proc prints them (either byte order). */
const REACHES_LOOPBACK = new Set([
  '0100007F', '7F000001', // 127.0.0.1
  '00000000', // 0.0.0.0
  '0'.repeat(32), // :: (takes IPv4 too unless the socket is IPv6-only)
  '0000000000000000FFFF00000100007F', '00000000000000000000FFFF7F000001', // ::ffff:127.0.0.1
  '0000000000000000FFFF000000000000', '00000000000000000000FFFF00000000', // ::ffff:0.0.0.0
]);

/**
 * The owners (uids) of the sockets listening on `port` where 127.0.0.1 reaches them, from the
 * text of /proc/net/tcp or /proc/net/tcp6. Lines that are not socket rows are skipped.
 */
export function loopbackListenerUids(table: string, port: number): number[] {
  const uids: number[] = [];
  for (const line of table.split('\n')) {
    // sl, local_address, rem_address, st, tx:rx queue, tr:when, retrnsmt, uid, …
    const fields = line.trim().split(/\s+/);
    if (fields.length < 8 || fields[3]?.toUpperCase() !== LISTEN) continue;
    const local = /^([0-9A-Fa-f]{8}|[0-9A-Fa-f]{32}):([0-9A-Fa-f]{4})$/.exec(fields[1]!);
    if (!local || parseInt(local[2]!, 16) !== port || !REACHES_LOOPBACK.has(local[1]!.toUpperCase())) continue;
    // A row whose owner can't be read still counts as a listener: -1 is trusted by nobody.
    uids.push(/^\d+$/.test(fields[7]!) ? Number(fields[7]) : -1);
  }
  return uids;
}

/**
 * Ourselves and root always. Beyond that: the configured service account
 * (`dictation_service_uid`) when there is one, otherwise any system account (below 1000).
 * Never another person's account.
 */
export function trustedServiceUid(uid: number, ownUid: number, serviceUid?: number): boolean {
  if (!Number.isInteger(uid) || uid < 0) return false;
  if (uid === 0 || uid === ownUid) return true;
  return serviceUid === undefined ? uid < FIRST_PERSON_UID : uid === serviceUid;
}

/** absent: nothing listens. untrusted: `uid` listens and is not trusted. unreadable: the socket table could not be read. */
export type ServiceTrust = { ok: true } | { ok: false; reason: 'absent' | 'untrusted' | 'unreadable'; uid?: number };

/** Every listener must be trusted: with two (address reuse) either could be the one that answers. */
export function judgeListeners(tables: string[], port: number, ownUid: number, serviceUid?: number): ServiceTrust {
  const uids = tables.flatMap((table) => loopbackListenerUids(table, port));
  if (!uids.length) return { ok: false, reason: 'absent' };
  const stranger = uids.find((uid) => !trustedServiceUid(uid, ownUid, serviceUid));
  return stranger === undefined ? { ok: true } : { ok: false, reason: 'untrusted', uid: stranger };
}

/** Looks at this PC's socket table now. Anything that can't be read is refused, never assumed fine. */
export async function dictationServiceTrust(serviceUid?: number, read: (path: string) => Promise<string> = (path) => readFile(path, 'utf8'),
  ownUid: number = typeof process.getuid === 'function' ? process.getuid() : -1): Promise<ServiceTrust> {
  try {
    const tables = [await read('/proc/net/tcp')];
    // No IPv6 on this PC: there is no such table, and that is fine.
    try { tables.push(await read('/proc/net/tcp6')); } catch (error) { if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error; }
    return judgeListeners(tables, DICTATION_PORT, ownUid, serviceUid);
  } catch { return { ok: false, reason: 'unreadable' }; }
}
