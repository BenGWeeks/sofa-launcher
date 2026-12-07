/**
 * Reading a Nostr Wallet Connect QR code from a camera on the TV PC, for Lightning Piggy's
 * scan screen. The camera is opened only while that screen is open, and every track is
 * stopped when it closes. A decoded code is handed on once and not kept here.
 */
import jsQR from 'jsqr';

export interface CameraChoice { deviceId: string; label: string }

/** Only this kind of code is passed on; anything else is ignored (a URL, a Wi-Fi code...). */
export const isNwcCode = (text: string): boolean => /^nostr\+walletconnect:\/\//i.test(text.trim());

/** The cameras on this PC, named as the system names them (numbered when it doesn't). */
export async function listCameras(): Promise<CameraChoice[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'videoinput').map((d, i) => ({ deviceId: d.deviceId, label: d.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '') || `Camera ${i + 1}` }));
}

export function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}

export async function openCamera(deviceId?: string): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), width: { ideal: 1280 }, height: { ideal: 720 } },
  });
}

/** Plain words for a camera that would not open. */
export function cameraProblem(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera found. Plug one in, or paste the connection instead.';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The camera isn’t allowed here.';
  if (name === 'NotReadableError') return 'The camera is busy in another app.';
  return 'The camera couldn’t start.';
}

/**
 * Look at the video about five times a second until a wallet connection code shows up.
 * Returns a stop function. Frames are scaled down first: QR codes held up to a TV camera
 * are big, and a smaller frame decodes much faster.
 */
export function watchForCode(video: HTMLVideoElement, onCode: (text: string) => void): () => void {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped || !ctx || video.readyState < 2 || !video.videoWidth) return;
    const scale = Math.min(1, 800 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'attemptBoth' });
    if (code?.data && isNwcCode(code.data)) onCode(code.data.trim());
  }, 200);
  return () => { stopped = true; clearInterval(timer); };
}
