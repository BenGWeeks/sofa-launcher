import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';

/**
 * Ten-foot legibility: 1rem is 1% of the screen width (19.2 px at 1080p), and nothing is read
 * from the sofa below 24 px, so no text is set smaller than --text-min (1.25rem).
 * Sizes written as calc(… * var(--ts)) are the artwork inside a scaled tile, not counted here.
 */
const ROOT = join(__dirname, '../src/renderer/src');
const MIN_REM = 1.25;
/** Files allowed some smaller sizes, and how many: the number may only go down. */
const EXCEPTIONS: Record<string, number> = {
  // The symbols on the drawing of the remote: sized as pictures, not read as text.
  'lib/RemoteDrawing.svelte': 4,
  // The Docker view's cards and details panel are a dense dashboard that needs its own redesign.
  'lib/ContainersView.svelte': 17,
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(svelte|css)$/.test(entry.name) ? [path] : [];
  });
}

function smallSizes(source: string): string[] {
  return [...source.matchAll(/font-size:\s*(\d*\.?\d+)rem/g)].filter(match => Number(match[1]) < MIN_REM).map(match => match[0]);
}

it('defines the smallest text size as 24 px at 1080p', () => {
  expect(readFileSync(join(ROOT, 'app.css'), 'utf8')).toMatch(/--text-min:\s*1\.25rem;/);
});

it('sets no text smaller than the ten-foot minimum', () => {
  const found = Object.fromEntries(sources(ROOT)
    .map(path => [relative(ROOT, path), smallSizes(readFileSync(path, 'utf8'))] as const)
    .filter(([file, sizes]) => sizes.length > (EXCEPTIONS[file] ?? 0)));
  expect(found).toEqual({});
});
