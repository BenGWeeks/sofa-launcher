import type { TileState } from '@shared/types';
import { TilePictures } from './tile-pictures';

/**
 * Tile artwork (data URLs, by tile id) for the tiles `shown` gives: a game's, or an app's own `art`.
 * Each is asked for once (TilePictures: again only when its `artVersion` changes), never waited on,
 * and artwork that arrives later (onGameArt) replaces it. Call it while a component is set up.
 */
export function tileArt(shown: () => readonly Pick<TileState, 'id' | 'group' | 'artVersion'>[]): Record<string, string | undefined> {
  const art = $state<Record<string, string | undefined>>({});
  const pictures = new TilePictures((id) => window.sofa.gameArt(id), (id, picture) => { art[id] = picture; });
  $effect(() => pictures.update(shown()));
  $effect(() => window.sofa.onGameArt(({ appId, value }) => { art[appId] = value; }));
  return art;
}
