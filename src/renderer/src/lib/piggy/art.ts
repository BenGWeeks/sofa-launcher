import { piggyTheme } from '@shared/piggy';

/** Bundled Lightning Piggy artwork (see assets/ATTRIBUTION.md); never fetched at run time. */
const files = import.meta.glob('../../assets/piggy/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const ART = new Map(Object.entries(files).map(([path, url]) => [path.replace(/^.*\/(.+)\.webp$/, '$1'), url]));

/** A theme's mascot picture. */
export const themeArt = (themeId: string): string => ART.get(piggyTheme(themeId).art) ?? ART.get('graffiti-pig')!;
export const pigArt = (): string => ART.get('graffiti-pig')!;
export const nwcIcon = (): string => ART.get('nwc')!;
