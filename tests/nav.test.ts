import { describe, expect, it } from 'vitest';
import { isBack, isOk, realMove } from '../src/renderer/src/lib/nav';

describe('isBack and isOk', () => {
  it('treats the remote\'s Back and a keyboard\'s Esc or Backspace as Back, and only Enter as OK', () => {
    for (const key of ['BrowserBack', 'GoBack', 'Escape', 'Backspace']) expect(isBack({ key })).toBe(true);
    for (const key of ['Enter', ' ', 'ArrowLeft', 'b']) expect(isBack({ key })).toBe(false);
    expect(isOk({ key: 'Enter' })).toBe(true);
    for (const key of [' ', 'Escape', 'ArrowRight']) expect(isOk({ key })).toBe(false);
  });
});

describe('realMove', () => {
  it('is true only when the pointer itself moved (not the page under a still pointer)', () => {
    expect(realMove({ movementX: 3, movementY: 0 } as PointerEvent)).toBe(true);
    expect(realMove({ movementX: 0, movementY: -1 } as PointerEvent)).toBe(true);
    expect(realMove({ movementX: 0, movementY: 0 } as PointerEvent)).toBe(false);
  });
});
