import type { TileState } from '@shared/types';

type PictureTile = Pick<TileState, 'id' | 'group' | 'artVersion'>;

/**
 * Asks for tile pictures: once each, and again only when a tile's `artVersion` changes.
 * Games are asked about even without a version (the launcher may know a picture of its own).
 * The old picture stays up until the new one arrives; a tile with no picture any more loses it.
 */
export class TilePictures {
  private asked = new Map<string, string>();

  constructor(
    private ask: (id: string) => Promise<string | null>,
    /** Show this picture (a data URL) on the tile, or none. */
    private show: (id: string, picture: string | undefined) => void,
  ) {}

  /** This tile is not shown any more: an answer still on its way is dropped, and showing it again asks again. */
  forget(id: string): void {
    this.asked.delete(id);
  }

  update(tiles: readonly PictureTile[]): void {
    for (const { id, group, artVersion } of tiles) {
      if (artVersion === undefined && group !== 'games') {
        if (this.asked.delete(id)) this.show(id, undefined);
        continue;
      }
      const version = artVersion ?? '';
      if (this.asked.get(id) === version) continue;
      this.asked.set(id, version);
      // An answer to an older question must not undo a newer one.
      void this.ask(id).then((picture) => { if (this.asked.get(id) === version) this.show(id, picture ?? undefined); }).catch(() => undefined);
    }
  }
}
