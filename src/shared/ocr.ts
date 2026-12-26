import { hasTotal, parseReceipt, type ParsedReceipt, type ReceiptLine } from './receipts.ts';
import type { StoreCode } from './types.ts';

// A photo is read as text and then parsed like any other receipt. This file
// undoes the usual misreadings first, and says how far the result can be trusted.

/** One printed line as read from a photo, with how sure the reader was (0 to 100). */
export interface ReadLine {
  text: string;
  sure: number;
}

/** A piece of a line as the reader reports it, with where it was in the photo. */
export interface Piece {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; y1: number };
}

/** Whole printed lines, top to bottom: a name and the price at the far edge are often reported apart. */
export function rows(pieces: Piece[]): ReadLine[] {
  const out: { mid: number; tall: number; parts: Piece[] }[] = [];
  for (const p of pieces) {
    // Wood grain and shadows around the paper read as scraps the reader itself does not believe.
    if (!p.text.trim() || p.confidence < 25) continue;
    const mid = (p.bbox.y0 + p.bbox.y1) / 2;
    const tall = p.bbox.y1 - p.bbox.y0;
    const row = out.find((r) => Math.abs(r.mid - mid) < Math.min(tall, r.tall) / 2);
    if (row) row.parts.push(p);
    else out.push({ mid, tall, parts: [p] });
  }
  return out.sort((a, b) => a.mid - b.mid).map((r) => ({
    text: cleanLine(r.parts.sort((a, b) => a.bbox.x0 - b.bbox.x0).map((p) => p.text.trim()).join(' ')),
    sure: Math.min(...r.parts.map((p) => p.confidence)),
  })).filter((l) => l.text);
}

const DIGIT: Record<string, string> = { O: '0', o: '0', Q: '0', D: '0', I: '1', l: '1', '|': '1', Z: '2', z: '2', S: '5', s: '5', G: '6', B: '8' };
const digits = (s: string) => s.replace(/[A-Za-z|]/g, (c) => DIGIT[c] ?? c);

const LIKE_DIGIT = '[0-9OoQDIl|ZzSsGB]';
// The price column: "8,99 N", "8 .99", "1O.99", "5.00- N". Scraps from the paper's edge may follow it.
const PRICE_END = new RegExp(`(^|\\s)(-?)\\s?\\$?\\s?(${LIKE_DIGIT}{1,5})\\s?[.,]\\s?(${LIKE_DIGIT}{2})\\s?(-?)((?:\\s*[^\\s0-9]{1,2}){0,3})\\s*$`);

/** A line from a photo with the usual misreadings put right. */
export function cleanLine(raw: string): string {
  let s = raw.replace(/[—–~]/g, '-').replace(/[“”"‘’`°«»]/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/\bSU[B8]\s?-?T[O0Q]TA[L1I|]/i, 'SUBTOTAL').replace(/\bT[O0Q]TA[L1I|](?![A-Za-z])/i, 'TOTAL');
  // Units next to a number: "48 0Z" is 48 oz, "1.23 1b" is pounds.
  s = s.replace(/(\d ?)[0Q]Z\b/gi, '$1OZ').replace(/(\d )[1I|]b\b/g, '$1lb').replace(/\/ ?[1I|]b\b/g, '/lb');
  const m = PRICE_END.exec(s);
  if (m && /\d/.test(m[3]! + m[4]!)) {
    const flag = /^\s*[A-Z*](?=\s|$)/i.test(m[6]!) ? ` ${m[6]!.trim()[0]!.toUpperCase()}` : '';
    s = `${s.slice(0, m.index)} ${m[2]}${digits(m[3]!)}.${digits(m[4]!)}${m[5]}${flag}`.trim();
  }
  // An item number at the start, after Costco's "E" and scraps from the paper's edge, perhaps with a letter in it by mistake.
  return s.replace(/^[^A-Za-z0-9$-]+/, '').replace(/^(?:\S ){0,2}(\S{4,8})(?= )/, (all, code: string) => {
    const fixed = digits(code);
    return /^\d+$/.test(fixed) && code.replace(/\D/g, '').length >= 4 ? fixed : all;
  });
}

/** Text with look-alike characters made equal, to tell if two readings are the same print. */
const canonical = (s: string) => digits(s.toUpperCase().replace(/[^A-Z0-9]/g, ''));

/**
 * Photos taken down a long receipt, in order, as one text per receipt. A photo
 * that has not reached the total goes on in the next one; lines that show in
 * both are kept once.
 */
export function joinPhotos(photos: ReadLine[][]): ReadLine[][] {
  const out: ReadLine[][] = [];
  let open = false;
  for (const photo of photos) {
    if (open) out[out.length - 1] = stitch(out[out.length - 1]!, photo);
    else out.push(photo);
    open = !hasTotal(out[out.length - 1]!.map((l) => l.text).join('\n'));
  }
  return out;
}

function stitch(a: ReadLine[], b: ReadLine[]): ReadLine[] {
  // Tax flags after the price are small and often read differently.
  const key = (l: ReadLine) => canonical(l.text.replace(/(\.\d\d-?) .*$/, '$1'));
  const x = a.map(key);
  const y = b.map(key);
  // The lines at a photo's edge are often cut through, so up to two may be ignored.
  for (let n = Math.min(x.length, y.length); n >= 2; n--) {
    for (let cutA = 0; cutA <= 2 && cutA + n <= x.length; cutA++) {
      for (let cutB = 0; cutB <= 2 && cutB + n <= y.length; cutB++) {
        const from = x.length - cutA - n;
        let same = 0;
        for (let i = 0; i < n; i++) if (x[from + i] && x[from + i] === y[cutB + i]) same++;
        if (same >= Math.max(2, n * 0.7)) return [...a.slice(0, from + n), ...b.slice(cutB + n)];
      }
    }
  }
  return [...a, ...b];
}

const offByOne = (a: string, b: string) => a.length === b.length && [...a].filter((c, i) => c !== b[i]).length === 1;

/**
 * Products this store's receipts named before keep their code even if a
 * character was misread, so the price reaches the item it is paired with. Only
 * look-alikes count: "MILK 1PCT" never becomes "MILK 2PCT".
 */
export function snapCodes(lines: ReceiptLine[], known: StoreCode[]): ReceiptLine[] {
  return lines.map((l) => {
    const number = /^\d+$/.test(l.code);
    // The same item number: the name on file was read before, perhaps from a clean PDF.
    const same = known.find((k) => k.code === l.code);
    if (same) return number ? { ...l, text: same.text } : l;
    const text = canonical(l.text);
    const hits = known.filter((k) =>
      canonical(k.text) === text && (number ? /^\d+$/.test(k.code) && offByOne(k.code, l.code) : !/^\d+$/.test(k.code)));
    return hits.length === 1 ? { ...l, code: hits[0]!.code, text: hits[0]!.text } : l;
  });
}

/** The better of two readings of one photo: the one that adds up, or else the closer one. */
export function better(a: ReadLine[], b: ReadLine[]): ReadLine[] {
  const score = (r: ReadLine[]) => {
    const parsed = parseReceipt(r.map((l) => l.text).join('\n'));
    return { off: Math.abs(offBy(parsed) ?? Infinity), n: parsed.lines.length };
  };
  const [x, y] = [score(a), score(b)];
  return y.off < x.off || (y.off === x.off && y.n > x.n) ? b : a;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * Whether the lines add up to what the receipt says, the best check there is
 * on a photo. Stores print the subtotal before or after savings. Undefined when
 * no total was read; otherwise how far off the lines are (0 is right).
 */
export function offBy(r: ParsedReceipt): number | undefined {
  const paid = cents(r.lines.reduce((n, l) => n + l.amount - l.savings, 0));
  const full = cents(r.lines.reduce((n, l) => n + l.amount, 0));
  if (r.subtotal !== undefined) {
    const a = cents(paid - r.subtotal);
    const b = cents(full - r.subtotal);
    return Math.abs(a) <= Math.abs(b) ? a : b;
  }
  if (r.total === undefined) return undefined;
  // Only the total: tax may be up to a tenth on top.
  return paid <= r.total + 0.005 && paid >= r.total / 1.11 ? 0 : cents(paid - r.total);
}
