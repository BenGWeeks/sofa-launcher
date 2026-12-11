import type { TileState } from '@shared/types';
import { TilePictures } from './tile-pictures';

/**
 * Tile artwork (data URLs, by tile id) for the tiles `shown` gives: a game's, or an app's own `art`.
 * Each is asked for once (TilePictures: again only when its `artVersion` changes), never waited on,
 * and artwork that arrives later (onGameArt) replaces it. Only the tiles shown now keep a picture:
 * one that leaves the set loses it (and is asked again if it comes back), and artwork pushed for any
 * other tile is ignored, so a window that lives for ever never gathers every game's picture.
 * Call it while a component is set up.
 */
export function tileArt(shown: () => readonly Pick<TileState, 'id' | 'group' | 'artVersion'>[]): Record<string, string | undefined> {
  const art = $state<Record<string, string | undefined>>({});
  let ids = new Set<string>();
  const pictures = new TilePictures((id) => window.sofa.gameArt(id), (id, picture) => {
    if (picture === undefined) delete art[id];
    else art[id] = picture;
  });
  $effect(() => {
    const tiles = shown();
    const next = new Set(tiles.map((tile) => tile.id));
    for (const id of ids) if (!next.has(id)) { pictures.forget(id); delete art[id]; }
    ids = next;
    pictures.update(tiles);
  });
  $effect(() => window.sofa.onGameArt(({ appId, value }) => { if (ids.has(appId)) art[appId] = value; }));
  return art;
}
