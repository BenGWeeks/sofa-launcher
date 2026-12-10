import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { artFileKey, artVersion } from '../src/main/tile-art';
import { TilePictures } from '../src/renderer/src/lib/tile-pictures';
import type { TileState } from '../src/shared/types';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sofa-tile-art-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const picture = (name: string, content: string) => { const file = join(dir, name); writeFileSync(file, content); return file; };
const version = (...files: string[]) => artVersion({ files, fetch: false });

describe('artVersion', () => {
  it('stays the same while nothing changes, and never holds the path', () => {
    const file = picture('a.png', 'one');
    const first = version(file);
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(version(file)).toBe(first);
  });
  it('changes with another file, and when the file is overwritten', () => {
    const a = picture('a.png', 'one');
    const first = version(a);
    expect(version(picture('b.png', 'one'))).not.toBe(first);
    writeFileSync(a, 'another picture');
    expect(version(a)).not.toBe(first);
  });
  it('changes when only the time, or only the permissions, of the file did', () => {
    const facts = { mtimeMs: 1, ctimeMs: 1, size: 3, isFile: () => true };
    const at = (over: Partial<typeof facts>) => artVersion({ files: ['/p/a.png'], fetch: false }, () => ({ ...facts, ...over }));
    expect(new Set([at({}), at({ mtimeMs: 2 }), at({ ctimeMs: 2 }), at({ size: 4 })]).size).toBe(4);
    expect(at({})).toBe(at({}));
  });
  it('has a version for a missing file, which changes once the file is there', () => {
    const missing = version(join(dir, 'a.png'));
    expect(missing).toBeDefined();
    expect(version(picture('a.png', 'one'))).not.toBe(missing);
  });
  it('is undefined for a tile with no picture, but not for a game still to be fetched', () => {
    expect(version()).toBeUndefined();
    expect(artVersion({ files: [], fetch: true })).toBeDefined();
  });
  it('follows every file that may be shown, and [games] fetchArt', () => {
    const [downloaded, local] = [picture('1.jpg', 'official'), picture('local.jpg', 'banner')];
    const first = version(downloaded, local);
    writeFileSync(local, 'a new banner');
    expect(version(downloaded, local)).not.toBe(first);
    expect(artVersion({ files: [local], fetch: true })).not.toBe(version(local));
  });
});

describe('artFileKey', () => {
  it('is null for what cannot be a picture: missing, a folder, over 20 MB', () => {
    expect(artFileKey(join(dir, 'missing.png'))).toBeNull();
    expect(artFileKey(dir)).toBeNull();
    const file = picture('a.png', 'one');
    expect(artFileKey(file)).toContain(file);
    expect(artFileKey(file, (f) => ({ ...statSync(f), size: 20_000_001, isFile: () => true }))).toBeNull();
  });
});

describe('TilePictures', () => {
  type Tile = Pick<TileState, 'id' | 'group' | 'artVersion'>;
  /** The tiles' pictures as the home screen has them; `files` is what the launcher answers. */
  function home(files: Record<string, string | null>) {
    const shown: Record<string, string | undefined> = {};
    const ask = vi.fn(async (id: string) => files[id] ?? null);
    const pictures = new TilePictures(ask, (id, value) => { shown[id] = value; });
    return { shown, ask, files, push: async (...tiles: Tile[]) => { pictures.update(tiles); await new Promise((r) => setTimeout(r, 0)); } };
  }

  it('asks once, however often the same tiles come round', async () => {
    const { ask, shown, push } = home({ market: 'one', 'steam-1': 'cover' });
    for (let i = 0; i < 5; i++) await push({ id: 'market', artVersion: 'v1' }, { id: 'steam-1', group: 'games', artVersion: 'g1' }, { id: 'netflix' });
    expect(ask.mock.calls).toEqual([['market'], ['steam-1']]);
    expect(shown).toEqual({ market: 'one', 'steam-1': 'cover' });
  });
  it('asks again for the one whose version changed: apps and games', async () => {
    const { ask, shown, files, push } = home({ market: 'one', 'steam-1': 'cover' });
    await push({ id: 'market', artVersion: 'v1' }, { id: 'steam-1', group: 'games', artVersion: 'g1' });
    files.market = 'two';
    await push({ id: 'market', artVersion: 'v2' }, { id: 'steam-1', group: 'games', artVersion: 'g1' });
    files['steam-1'] = 'new cover';
    await push({ id: 'market', artVersion: 'v2' }, { id: 'steam-1', group: 'games', artVersion: 'g2' });
    expect(ask.mock.calls).toEqual([['market'], ['steam-1'], ['market'], ['steam-1']]);
    expect(shown).toEqual({ market: 'two', 'steam-1': 'new cover' });
  });
  it('drops the picture when `art` is removed, and never brings the old one back', async () => {
    const { ask, shown, files, push } = home({ market: 'one' });
    await push({ id: 'market', artVersion: 'v1' });
    await push({ id: 'market' });
    expect(shown.market).toBeUndefined();
    await push({ id: 'market' });
    expect(ask).toHaveBeenCalledTimes(1);
    files.market = 'two';
    await push({ id: 'market', artVersion: 'v2' });
    expect(shown.market).toBe('two');
    // The very same picture put back is asked for again too.
    await push({ id: 'market' });
    await push({ id: 'market', artVersion: 'v2' });
    expect(ask).toHaveBeenCalledTimes(3);
    expect(shown.market).toBe('two');
  });
  it('a path that no longer leads to a picture clears the tile; fixing it shows the new one', async () => {
    const { shown, files, push } = home({ market: 'one' });
    await push({ id: 'market', artVersion: 'v1' });
    files.market = null;
    await push({ id: 'market', artVersion: 'wrong path' });
    expect(shown.market).toBeUndefined();
    files.market = 'two';
    await push({ id: 'market', artVersion: 'v2' });
    expect(shown.market).toBe('two');
  });
  it('asks once about a game without a version, and clears a game whose picture went', async () => {
    const { ask, shown, files, push } = home({ invaders: 'one' });
    await push({ id: 'invaders', group: 'games', artVersion: 'v1' }, { id: 'demo', group: 'games' });
    files.invaders = null;
    await push({ id: 'invaders', group: 'games' }, { id: 'demo', group: 'games' });
    await push({ id: 'invaders', group: 'games' }, { id: 'demo', group: 'games' });
    expect(ask.mock.calls).toEqual([['invaders'], ['demo'], ['invaders']]);
    expect(shown.invaders).toBeUndefined();
  });
  it('ignores a late answer about an older picture', async () => {
    const answers: ((value: string) => void)[] = [];
    const shown: (string | undefined)[] = [];
    const pictures = new TilePictures(() => new Promise((resolve) => answers.push(resolve)), (_id, value) => shown.push(value));
    pictures.update([{ id: 'market', artVersion: 'v1' }]);
    pictures.update([{ id: 'market', artVersion: 'v2' }]);
    pictures.update([{ id: 'other', artVersion: 'v1' }]);
    pictures.update([{ id: 'other' }]); // removed before its picture came
    answers[1]!('two'); answers[0]!('one'); answers[2]!('gone');
    await new Promise((r) => setTimeout(r, 0));
    expect(shown).toEqual([undefined, 'two']);
  });
  it('keeps going when an answer fails', async () => {
    const pictures = new TilePictures(async () => { throw new Error('no launcher'); }, () => { throw new Error('nothing to show'); });
    pictures.update([{ id: 'market', artVersion: 'v1' }]);
    await new Promise((r) => setTimeout(r, 0));
  });
});
