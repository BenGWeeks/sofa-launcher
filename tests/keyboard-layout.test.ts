import { describe, it, expect } from 'vitest';
import { keyboardRows, moveKeyboardFocus, MIC_FOCUS } from '../src/renderer/src/lib/keyboard-layout';

describe('Remote keyboard pages', () => {
  it('keeps numbers above both letters and symbols, with persistent actions', () => {
    expect(keyboardRows('letters', false)[0]?.join('')).toBe('1234567890');
    expect(keyboardRows('letters', false)[1]?.join('')).toBe('qwertyuiop');
    expect(keyboardRows('letters', true)[1]?.join('')).toBe('QWERTYUIOP');
    expect(keyboardRows('symbols', false)[0]?.join('')).toBe('1234567890');
    expect(keyboardRows('symbols', false).flat()).toContain('£');
    for (const symbol of ['.', ',', '@', "'", '(', ')']) expect(keyboardRows('symbols', false).flat()).toContain(symbol);
    for (const page of ['letters', 'symbols'] as const) {
      expect(keyboardRows(page, false).at(-1)).toEqual([page === 'letters' ? '#+=' : 'ABC', 'Space', 'Type text', 'Search', 'Cancel']);
      expect(keyboardRows(page, false).flat()).not.toContain('Mic');
    }
  });
  it('aligns vertical movement across different row lengths and keeps horizontal movement within a row', () => {
    const rows = keyboardRows('letters', false);
    expect(moveKeyboardFocus(rows, 19, 'ArrowDown')).toBe(28);
    expect(moveKeyboardFocus(rows, 28, 'ArrowRight')).toBe(28);
    expect(moveKeyboardFocus(rows, 29, 'ArrowLeft')).toBe(29);
    expect(moveKeyboardFocus(rows, 37, 'ArrowDown')).toBe(42);
    expect(moveKeyboardFocus(rows, 12, 'ArrowUp')).toBe(2);
  });
  it('reaches the microphone with Up from the number row and returns with Down', () => {
    for (const page of ['letters', 'symbols'] as const) {
      const rows = keyboardRows(page, false);
      for (let key = 0; key < 10; key++) expect(moveKeyboardFocus(rows, key, 'ArrowUp')).toBe(MIC_FOCUS);
      // Down goes back to the key it came from; without one, to the key under the microphone.
      expect(moveKeyboardFocus(rows, MIC_FOCUS, 'ArrowDown', 4)).toBe(4);
      expect(moveKeyboardFocus(rows, MIC_FOCUS, 'ArrowDown')).toBe(9);
      expect(moveKeyboardFocus(rows, MIC_FOCUS, 'ArrowDown', 99)).toBe(9);
      for (const key of ['ArrowUp', 'ArrowLeft', 'ArrowRight']) expect(moveKeyboardFocus(rows, MIC_FOCUS, key, 4)).toBe(MIC_FOCUS);
    }
  });
});
