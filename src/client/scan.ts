// Reads a barcode with the camera, on this device. The reader is part of
// Froogal and kept with the app, so it works in a store with no signal.
import { expandUpcE, validBarcode } from '../shared/barcode.ts';

let ready: Promise<typeof import('zxing-wasm/reader')> | undefined;

function reader() {
  ready ??= Promise.all([import('zxing-wasm/reader'), import('zxing-wasm/reader/zxing_reader.wasm?url')]).then(async ([lib, wasm]) => {
    await lib.prepareZXingModule({ overrides: { locateFile: () => wasm.default }, fireImmediately: true });
    return lib;
  }).catch((e) => { ready = undefined; throw e; });
  return ready;
}

/** The product barcode in a picture, if there is one. */
export async function barcodeIn(image: ImageData): Promise<string | undefined> {
  const lib = await reader();
  const found = await lib.readBarcodes(image, { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE'], tryHarder: true, maxNumberOfSymbols: 1 });
  const hit = found.find((r) => r.isValid);
  if (!hit) return undefined;
  const text = hit.text.replace(/\D/g, '');
  // A 12-digit UPC is reported as 13 digits with a 0 in front.
  const full = hit.format === 'UPCE' ? expandUpcE(text) : text.replace(/^0(?=\d{12}$)/, '');
  return validBarcode(full) ? full : undefined;
}

/** Shows the camera in `video` until a barcode is read twice running. Returns a function that stops it. */
export async function scan(video: HTMLVideoElement, found: (code: string) => void): Promise<() => void> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the camera here. Type the digits instead.');
  const [stream] = await Promise.all([
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } }),
    reader(),
  ]).catch((e: unknown) => {
    throw new Error(e instanceof DOMException && e.name === 'NotAllowedError'
      ? 'Froogal may not use the camera. Allow it in the browser settings, or type the digits.'
      : 'The scanner could not start. Type the digits instead.');
  });
  let live = true;
  const stop = () => {
    live = false;
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  let last = '';
  const look = async () => {
    if (!live) return;
    if (video.videoWidth) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      g.drawImage(video, 0, 0);
      const code = await barcodeIn(g.getImageData(0, 0, canvas.width, canvas.height)).catch(() => undefined);
      if (!live) return;
      if (code && code === last) {
        stop();
        found(code);
        return;
      }
      if (code) last = code;
    }
    setTimeout(() => void look(), 120);
  };
  video.srcObject = stream;
  void video.play().catch(() => {});
  void look();
  return stop;
}
