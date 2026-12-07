export type KeyboardPage = 'letters' | 'symbols';

/** Focus value for the microphone button, which sits above the key rows beside the text box. */
export const MIC_FOCUS = -1;

export function keyboardRows(page: KeyboardPage, shift: boolean): string[][] {
  const bottom = [page === 'letters' ? '#+=' : 'ABC', 'Space', 'Type text', 'Search', 'Cancel'];
  if (page === 'symbols') return [
    [...'1234567890'], [...'[]{}#%^*+=()'], [...'_\\|~<>€£¥•@'], [...'-/:;!?$".,\'', 'Delete'], bottom,
  ];
  const letters = (row: string) => [...(shift ? row.toUpperCase() : row)];
  return [[...'1234567890'], letters('qwertyuiop'), letters('asdfghjkl'), ['Shift', ...letters('zxcvbnm'), 'Delete'], bottom];
}

/**
 * Move between rows of different widths using the nearest relative position. Up from the
 * top row reaches the microphone; Down from it returns to `micReturn`, the top-row key it
 * was reached from (the key under the microphone when it wasn't reached from one).
 */
export function moveKeyboardFocus(rows: string[][], focus: number, key: string, micReturn = -1): number {
  const top = rows[0]!.length;
  if (focus === MIC_FOCUS) return key === 'ArrowDown' ? (micReturn >= 0 && micReturn < top ? micReturn : top - 1) : MIC_FOCUS;
  let row = 0, offset = 0;
  while (row < rows.length - 1 && focus >= offset + rows[row]!.length) offset += rows[row++]!.length;
  const column = focus - offset, length = rows[row]!.length;
  if (key === 'ArrowLeft') return Math.max(offset, focus - 1);
  if (key === 'ArrowRight') return Math.min(offset + length - 1, focus + 1);
  const target = key === 'ArrowUp' ? row - 1 : key === 'ArrowDown' ? row + 1 : row;
  if (target < 0) return MIC_FOCUS;
  if (target >= rows.length || target === row) return focus;
  const targetLength = rows[target]!.length;
  const next = Math.round(column / Math.max(1, length - 1) * (targetLength - 1));
  return rows.slice(0, target).reduce((sum, current) => sum + current.length, 0) + next;
}
