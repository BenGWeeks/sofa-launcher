/** Diagnostic lines the launcher writes; only these get a time, so CLI output stays unchanged. */
const TAGGED = /^(Open|Home|Remote|Watchdog|Fullscreen|Back|Audio|NowPlaying|Control):/;

/** Prefix a tagged diagnostic line with the local time (matching journalctl), to the millisecond. */
export function withLogTime(line: unknown, now = new Date()): unknown {
  if (typeof line !== 'string' || !TAGGED.test(line)) return line;
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)} ${line}`;
}
