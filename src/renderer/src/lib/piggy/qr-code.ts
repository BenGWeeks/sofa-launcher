import qrcode from 'qrcode-generator';

/**
 * A QR code drawn as one SVG path (made here, in the page: nothing is sent anywhere to draw it).
 * `size` is the modules across, without the quiet zone; `path` draws the dark ones, 1 unit each.
 */
export function qrPath(text: string): { size: number; path: string } {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) if (qr.isDark(r, c)) path += `M${c} ${r}h1v1h-1z`;
  }
  return { size, path };
}

/** The address as shown under the code: without "http://". */
export function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, '');
}
