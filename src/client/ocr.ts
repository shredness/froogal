// Reads photos of receipts on this device. The reader (Tesseract) and its
// English data come from Froogal itself and load only when a photo is chosen;
// the photo is never sent anywhere.
import type Tesseract from 'tesseract.js';
import { better, offBy, rows, type ReadLine } from '../shared/ocr.ts';
import { parseReceipt } from '../shared/receipts.ts';

const MAX_SIDE = 4000;
const MAX_PIXELS = 9_000_000;

/**
 * Even out a photo's light: each pixel is set against the average around it, so
 * a shadow or a fold does not read as ink. Works in place on RGBA pixels.
 */
export function evenLight(px: Uint8ClampedArray, w: number, h: number) {
  const grey = new Uint8Array(w * h);
  for (let i = 0; i < grey.length; i++) grey[i] = (px[i * 4]! * 77 + px[i * 4 + 1]! * 150 + px[i * 4 + 2]! * 29) >> 8;
  // Sums of everything above and left, to average any box in four steps.
  const sum = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += grey[y * w + x]!;
      sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1]! + row;
    }
  }
  const around = Math.max(12, Math.round(w / 40));
  const mean = (x: number, y: number, r: number) => {
    const x0 = Math.max(0, x - r);
    const x1 = Math.min(w, x + r + 1);
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    const box = sum[y1 * (w + 1) + x1]! - sum[y0 * (w + 1) + x1]! - sum[y1 * (w + 1) + x0]! + sum[y0 * (w + 1) + x0]!;
    return box / ((x1 - x0) * (y1 - y0));
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // The pixel is itself averaged with its neighbours, so camera grain does not read as dots.
      // Paper then lands at white, and anything half as bright as its surroundings at black.
      const v = (mean(x, y, 1) / (mean(x, y, around) || 1) - 0.5) * 730;
      const i = (y * w + x) * 4;
      px[i] = px[i + 1] = px[i + 2] = v;
      px[i + 3] = 255;
    }
  }
}

async function prepare(file: File): Promise<HTMLCanvasElement> {
  const img = await createImageBitmap(file); // turned the way the phone was held
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height), Math.sqrt(MAX_PIXELS / (img.width * img.height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  const data = g.getImageData(0, 0, canvas.width, canvas.height);
  evenLight(data.data, canvas.width, canvas.height);
  g.putImageData(data, 0, 0);
  return canvas;
}

async function startReader() {
  const [{ createWorker, OEM, PSM }, worker, core] = await Promise.all([
    import('tesseract.js').then((m) => m.default ?? m),
    import('tesseract.js/dist/worker.min.js?url'),
    import('tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url'),
  ]);
  const at = (path: string) => new URL(path, location.origin).href;
  // Without the error handler, a start that fails would never answer.
  const reader = await new Promise<Awaited<ReturnType<typeof createWorker>>>((resolve, reject) => {
    createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: at(worker.default),
      corePath: at(core.default),
      langPath: at('/assets/tesseract-eng-1'), // put there by vite.config.ts
      workerBlobURL: false,
      cacheMethod: 'none',
      errorHandler: reject,
    }).then(resolve, reject);
  });
  /** `mode` is how the reader looks for lines on the page. */
  const read = async (canvas: HTMLCanvasElement, mode: Tesseract.PSM) => {
    await reader.setParameters({ tessedit_pageseg_mode: mode, preserve_interword_spaces: '1', user_defined_dpi: '300' });
    const { data } = await reader.recognize(canvas, { rotateAuto: true }, { text: true, blocks: true });
    return rows((data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines)));
  };
  return {
    async lines(canvas: HTMLCanvasElement): Promise<ReadLine[]> {
      const first = await read(canvas, PSM.SINGLE_COLUMN);
      const parsed = parseReceipt(first.map((l) => l.text).join('\n'));
      // Does not add up, or nothing was found: look at the page another way and keep the better reading.
      return offBy(parsed) || !parsed.lines.length ? better(first, await read(canvas, PSM.SINGLE_BLOCK)) : first;
    },
    stop: () => void reader.terminate(),
  };
}

/** The printed lines of each photo, top to bottom. Unreadable photos are reported and left out. */
export async function readPhotos(files: File[], say: (text: string) => void, failed: (name: string) => void): Promise<ReadLine[][]> {
  say('Getting the photo reader ready…');
  let reader: Awaited<ReturnType<typeof startReader>>;
  try {
    reader = await startReader();
  } catch {
    files.forEach((f) => failed(f.name));
    return [];
  }
  const out: ReadLine[][] = [];
  try {
    for (const [n, file] of files.entries()) {
      say(`Reading photo ${n + 1} of ${files.length}. This can take a little while on a phone…`);
      try {
        const lines = await reader.lines(await prepare(file));
        if (lines.length) out.push(lines);
        else failed(file.name);
      } catch {
        failed(file.name);
      }
    }
  } finally {
    reader.stop();
  }
  return out;
}
