import { describe, expect, it } from 'vitest';
import { keepPlayingOffered, keepPlayingState } from '../src/main/keep-playing';
import { keepsPlaying, type KeptApp } from '../src/main/kept-music';
import { isAssistant } from '../src/main/assistant';
import { parseConfig, SEED_CONFIG } from '../src/main/config';
import { editAppPauseWhenLeft } from '../src/main/config-writer';
import { keepPlayingLabel, keepPlayingShown } from '../src/renderer/src/lib/keep-playing';

const TIDAL: KeptApp = { id: 'tidal', name: 'TIDAL', type: 'web', pauseWhenLeft: false };
const SPOTIFY: KeptApp = { id: 'spotify', name: 'Spotify', type: 'desktop', flatpak: 'com.spotify.Client', pauseWhenLeft: false };
const GAME: KeptApp = { id: 'steam-1', name: 'A game', type: 'desktop', group: 'games', pauseWhenLeft: false };
const YOUTUBE: KeptApp = { id: 'youtube', name: 'YouTube', type: 'web' };

describe('Nod.ie under another id', () => {
  const alias = parseConfig('[[apps]]\nid = "assistant"\ncatalogue = "nodie"\npauseWhenLeft = false\n').apps[0]!;
  it('is still Nod.ie: by catalogue, window class or program', () => {
    expect(alias.catalogue).toBe('nodie');
    expect(isAssistant(alias)).toBe(true);
    expect(isAssistant({ id: 'helper', wmClass: 'Nodie' })).toBe(true);
    expect(isAssistant({ id: 'helper', command: ['/home/someone/.local/bin/nodie-desktop', '--tv'] })).toBe(true);
    expect(isAssistant({ id: 'tidal', catalogue: 'tidal', wmClass: 'sofa-tidal', command: ['/usr/bin/edge'] })).toBe(false);
  });
  it('is never kept playing, nor offered the toggle', () => {
    expect(keepsPlaying(alias)).toBe(false);
    expect(keepPlayingOffered(alias, true)).toBe(false);
  });
});

describe('Menu → Keep playing when I leave: who is offered it', () => {
  it('a web or desktop app with its own [[apps]] entry, on when it keeps playing', () => {
    expect(keepPlayingState(TIDAL, true)).toEqual({ appId: 'tidal', on: true });
    expect(keepPlayingState(YOUTUBE, true)).toEqual({ appId: 'youtube', on: false });
    expect(keepPlayingState({ ...TIDAL, pauseWhenLeft: true }, true)).toEqual({ appId: 'tidal', on: false });
    expect(keepPlayingState(SPOTIFY, true)).toEqual({ appId: 'spotify', on: true });
  });

  it('not for games, cameras, Nod.ie, Docker, Lightning Piggy, a detected app with no entry, or nothing', () => {
    expect(keepPlayingOffered(GAME, true)).toBe(false);
    expect(keepPlayingOffered({ id: 'camera-door', name: 'Door', type: 'camera' }, true)).toBe(false);
    expect(keepPlayingOffered({ id: 'nodie', name: 'Nod.ie', type: 'web' }, true)).toBe(false);
    expect(keepPlayingOffered({ id: 'docker', name: 'Docker', type: 'containers' }, true)).toBe(false);
    expect(keepPlayingOffered({ id: 'lightning-piggy', name: 'Lightning Piggy', type: 'piggy' }, true)).toBe(false);
    expect(keepPlayingOffered({ id: 'steam-220', name: 'A game', type: 'desktop', group: 'games' }, false)).toBe(false);
    expect(keepPlayingOffered(YOUTUBE, false)).toBe(false);
    expect(keepPlayingOffered(null, true)).toBe(false);
    expect(keepPlayingState(undefined, true)).toBeNull();
  });

  it('from config.toml: the seed apps and a web app of your own', () => {
    const config = parseConfig(`${SEED_CONFIG}\n[[apps]]\nid = "sofa-podcasts"\nname = "Podcasts"\ntype = "web"\nurl = "https://podcasts.example.org/"\npauseWhenLeft = false\n`);
    const offered = (id: string) => keepPlayingState(config.apps.find((a) => a.id === id), config.configuredApps.some((c) => c.app.id === id));
    expect(offered('tidal')).toEqual({ appId: 'tidal', on: true });
    expect(offered('netflix')).toEqual({ appId: 'netflix', on: false });
    expect(offered('sofa-podcasts')).toEqual({ appId: 'sofa-podcasts', on: true });
    expect(offered('nodie')).toBeNull();
  });
});

describe('Menu: "Keep playing when I leave" on the panel', () => {
  it('is shown for the app the Menu is over, when main offers it', () => {
    expect(keepPlayingShown({ appId: 'tidal', on: true }, 'tidal')).toBe(true);
    expect(keepPlayingShown({ appId: 'tidal', on: true }, 'youtube')).toBe(false);
    expect(keepPlayingShown(null, 'tidal')).toBe(false);
    expect(keepPlayingShown(undefined, null)).toBe(false);
  });

  it('says On or Off', () => {
    expect(keepPlayingLabel({ appId: 'tidal', on: true })).toBe('Keep playing when I leave: On');
    expect(keepPlayingLabel({ appId: 'youtube', on: false })).toBe('Keep playing when I leave: Off');
  });
});

describe('Keep playing: the edit keeps each line’s own ending', () => {
  it('replay: one CRLF line in the file never turns the LF lines of other app blocks into CRLF', () => {
    const source = '[[apps]]\nid = "netflix"\ncatalogue = "netflix"\n\n[[apps]]\r\nid = "tidal"\r\ncatalogue = "tidal"\r\n\n[[apps]]\nid = "youtube"\ncatalogue = "youtube"\n';
    const edited = editAppPauseWhenLeft(source, 'tidal', true);
    expect(edited).toBe('[[apps]]\nid = "netflix"\ncatalogue = "netflix"\n\n[[apps]]\r\nid = "tidal"\r\npauseWhenLeft = true\r\ncatalogue = "tidal"\r\n\n[[apps]]\nid = "youtube"\ncatalogue = "youtube"\n');
    // An inserted line in an LF block takes the id line's LF.
    expect(editAppPauseWhenLeft(source, 'youtube', false)).toBe(source.replace('id = "youtube"\n', 'id = "youtube"\npauseWhenLeft = false\n'));
  });
});
