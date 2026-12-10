import { describe, expect, it } from 'vitest';
import { STRIP_BUTTONS, entersStrip, keepPlayingLabel, keepPlayingShown, moveStripFocus, stripHeading, stripLabel, stripLine } from '../src/renderer/src/lib/background-strip';
import type { BackgroundView } from '../src/shared/types';

const VIEW: BackgroundView = { appId: 'tidal', name: 'TIDAL', state: 'playing', title: 'Track', artist: 'Band' };

describe('Home: the "Playing in the background" strip', () => {
  it('Play/Pause, Stop and Open, in that order, saying what they do now', () => {
    expect(STRIP_BUTTONS).toEqual(['toggle', 'stop', 'open']);
    expect(STRIP_BUTTONS.map((b) => stripLabel(VIEW, b))).toEqual(['Pause', 'Stop', 'Open TIDAL']);
    expect(stripLabel({ ...VIEW, state: 'paused' }, 'toggle')).toBe('Play');
    expect(stripLabel({ ...VIEW, state: 'stopped' }, 'toggle')).toBe('Play');
  });

  it('heads itself by what the player is doing, with the title and artist when known', () => {
    expect(stripHeading(VIEW)).toBe('Playing in the background');
    expect(stripHeading({ ...VIEW, state: 'paused' })).toBe('Paused in the background');
    expect(stripHeading({ ...VIEW, state: 'stopped' })).toBe('Stopped in the background');
    expect(stripLine(VIEW)).toBe('Track · Band');
    expect(stripLine({ ...VIEW, artist: null })).toBe('Track');
    expect(stripLine({ ...VIEW, title: null, artist: null })).toBe('');
  });

  it('Left/Right move between its buttons and stop at the ends; Down leaves it; Up stays', () => {
    expect(moveStripFocus(0, 'ArrowLeft')).toBe(0);
    expect(moveStripFocus(0, 'ArrowRight')).toBe(1);
    expect(moveStripFocus(2, 'ArrowRight')).toBe(2);
    expect(moveStripFocus(1, 'ArrowUp')).toBe(1);
    expect(moveStripFocus(1, 'ArrowDown')).toBeNull();
  });

  it('Up reaches it only from the top line of tiles, and only when it is there', () => {
    expect(entersStrip('ArrowUp', true, false, false)).toBe(true);
    expect(entersStrip('ArrowUp', true, false, true)).toBe(false); // Up moved between rows
    expect(entersStrip('ArrowUp', true, true, false)).toBe(false); // on the footer: Up returns to the tiles
    expect(entersStrip('ArrowUp', false, false, false)).toBe(false); // nothing behind
    expect(entersStrip('ArrowLeft', true, false, false)).toBe(false);
  });
});

describe('Menu: "Keep playing when I leave"', () => {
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
