// Reads the text out of a PDF receipt in the browser. The file never leaves
// the computer: pdf.js runs here, loaded from Froogal itself, only when needed.

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

/** Text items as lines: grouped by height on the page, left to right. */
export function linesFromItems(items: TextItem[]): string[] {
  const rows: { y: number; h: number; parts: { x: number; end: number; str: string }[] }[] = [];
  for (const it of items) {
    if (!it.str.trim()) continue;
    const x = it.transform[4]!;
    const y = it.transform[5]!;
    const h = Math.abs(it.height || it.transform[3]! || 10);
    const row = rows.find((r) => Math.abs(r.y - y) <= Math.max(2, Math.min(r.h, h) * 0.5));
    const part = { x, end: x + it.width, str: it.str };
    if (row) row.parts.push(part);
    else rows.push({ y, h, parts: [part] });
  }
  // PDF y grows upward, so the top line has the biggest y.
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    r.parts.sort((a, b) => a.x - b.x);
    let line = '';
    let end = -Infinity;
    for (const p of r.parts) {
      // Pieces of one word sit edge to edge; columns have a gap between them.
      line += line && p.x - end > 1 ? ' ' + p.str : p.str;
      end = p.end;
    }
    return line.replace(/\s+/g, ' ').trim();
  });
}

let loaded: Promise<typeof import('pdfjs-dist')> | undefined;

function pdfjs() {
  loaded ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  });
  return loaded;
}

/** Every page's text, one line per printed line, pages in order. */
export async function pdfText(file: File): Promise<string> {
  const lib = await pdfjs();
  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
  });
  const doc = await task.promise;
  try {
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push(linesFromItems(content.items.filter((i): i is TextItem & typeof i => 'str' in i) as TextItem[]).join('\n'));
    }
    return pages.join('\n');
  } finally {
    void task.destroy();
  }
}
