import type { WebContents } from 'electron';

/**
 * Screenshot mode (--demo-screen=piggy), after the capture: drive the real Lightning Piggy view
 * with the remote's keys. Left/Right switch the piggy, OK opens a wallet's options, Remove asks
 * first with Cancel highlighted, Back steps out one level at a time and finally leaves.
 */
export async function verifyPiggyView(contents: WebContents): Promise<void> {
  const js = <T>(code: string) => contents.executeJavaScript(code) as Promise<T>;
  const press = async (key: string) => {
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, cancelable: true }))`);
    await new Promise((r) => setTimeout(r, 120));
  };
  const name = () => js<string>(`document.querySelector('.piggy .info h1')?.textContent ?? ''`);
  const lcd = () => js<string>(`document.querySelector('.piggy .device .digits')?.textContent ?? ''`);
  if (await name() !== 'Piggy 1' || await lcd() !== '21,000') throw new Error('Lightning Piggy must open on the first wallet and show its balance');
  await press('ArrowRight');
  if (await name() !== 'Savings' || await lcd() !== '150,000') throw new Error('Right must switch to the next piggy');
  await press('1');
  if (await name() !== 'Piggy 1') throw new Error('A number must jump to that piggy');
  await press('Enter');
  if (!await js<boolean>(`[...document.querySelectorAll('.sheet .opt')].map((b) => b.textContent.trim()).join('|') === 'Rename|Change card|Remove|Close'`)) throw new Error('OK must open the wallet options');
  await press('ArrowDown'); await press('ArrowDown'); await press('Enter');
  if (!await js<boolean>(`document.querySelector('.sheet h2')?.textContent === 'Remove Piggy 1?' && document.querySelector('.sheet .opt.focused')?.textContent.trim() === 'Cancel'`)) throw new Error('Remove must ask first, with Cancel highlighted');
  await press('Enter');
  if (!await js<boolean>(`!!document.querySelector('.sheet .menu')`)) throw new Error('Cancel must return to the options');
  await press('Escape');
  if (await js<boolean>(`!!document.querySelector('.sheet')`)) throw new Error('Back must close the options');
  // Nothing secret could be on the page: there is none in demo mode, and the page never gets any.
  if (await js<boolean>(`document.body.innerHTML.includes('walletconnect://')`)) throw new Error('No connection string may reach the page');
  await press('Escape');
  if (await js<boolean>(`!!document.querySelector('.piggy')`)) throw new Error('Back must leave Lightning Piggy');
  console.log('Lightning Piggy switching, options, remove confirmation and Back verified');
}

/**
 * Screenshot mode (--demo-screen=piggy-add), after the capture: the add screen opens on the
 * phone step (a QR code of the demo address), ◀ ▶ move between the other ways, OK on the TV
 * camera opens the scanner, and Back returns to a fresh phone step, then leaves.
 */
export async function verifyPiggyAdd(contents: WebContents): Promise<void> {
  const js = <T>(code: string) => contents.executeJavaScript(code) as Promise<T>;
  const press = async (key: string) => {
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, cancelable: true }))`);
    await new Promise((r) => setTimeout(r, 150));
  };
  const focused = () => js<string>(`document.querySelector('.add .alt.focused')?.textContent.trim() ?? ''`);
  const showsCode = () => js<boolean>(`!!document.querySelector('.add .code svg path') && /^192\\.0\\.2\\.10:8765\\/pair\\/[0-9a-f]{32}$/.test(document.querySelector('.add .url')?.textContent ?? '')`);
  if (!await showsCode()) throw new Error('Adding a wallet must open on the phone step, with a QR code and its address');
  if (!await js<boolean>(`!!document.querySelector('.add .scan-it')?.textContent.includes('Scan with your phone’s camera')`)) throw new Error('The phone step must say to scan with the phone');
  if (await focused() !== 'Use the TV camera instead') throw new Error('The TV camera must be the first other way');
  await press('ArrowRight');
  if (await focused() !== 'Paste on this PC') throw new Error('Right must move to Paste');
  await press('ArrowRight');
  if (await focused() !== 'Paste on this PC') throw new Error('Right must stop at the last button');
  await press('ArrowLeft');
  await press('Enter');
  if (!await js<boolean>(`!!document.querySelector('.add .viewfinder')`)) throw new Error('OK on the TV camera must open the scanner');
  await press('Escape');
  if (!await showsCode()) throw new Error('Back from the scanner must return to the phone step with a code');
  await press('Escape');
  if (await js<boolean>(`!!document.querySelector('.add')`)) throw new Error('Back must leave adding a wallet');
  console.log('Lightning Piggy phone step, other ways and Back verified');
}
