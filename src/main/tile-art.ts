/**
 * When a tile's picture has to be asked for again. Every tile with a picture carries a short
 * version of it (never the path); the renderer asks for the picture when that changes. Files are
 * looked at when the apps are set up again (a config reload, Home coming back), not each time the
 * tiles' states are read.
 */
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';

type Stat = (file: string) => { mtimeMs: number; ctimeMs: number; size: number; isFile(): boolean };
const MAX_ART_BYTES = 20_000_000;

/**
 * A picture file as it is now: changes with its path, its content or (ctime) its permissions.
 * Null for a file that can't be used as a picture: missing, a folder, or too big.
 */
export function artFileKey(file: string, stat: Stat = statSync): string | null {
  try {
    const s = stat(file);
    return s.isFile() && s.size <= MAX_ART_BYTES ? `${file}:${s.mtimeMs}:${s.ctimeMs}:${s.size}` : null;
  } catch { return null; }
}

/** Where a tile's picture comes from: the files to try in order, and whether a download is still wanted. */
export interface ArtSources { files: string[]; fetch: boolean }

/**
 * The version of a tile's picture, or undefined for a tile with none. A missing file has a version
 * too, so that it changes once the file is there.
 */
export function artVersion({ files, fetch }: ArtSources, stat?: Stat): string | undefined {
  if (!files.length && !fetch) return undefined;
  const facts = files.map((file) => artFileKey(file, stat) ?? `${file}:missing`);
  return createHash('sha256').update(JSON.stringify([fetch, ...facts])).digest('hex').slice(0, 16);
}
