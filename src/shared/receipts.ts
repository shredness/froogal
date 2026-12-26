import { UNITS, type Offer, type State, type StoreCode, type Unit } from './types.ts';

// Receipts are read from text: copied from the store's receipt page, a saved
// copy of it, or (later) a photo read on the phone. Nothing here signs in
// anywhere; the person brings the receipt.

/** One bought product on a receipt, as the op carries it. */
export interface ReceiptLine {
  /** The store's own number for the product, or the cleaned-up text when it prints none. */
  code: string;
  text: string;
  qty: number;
  /** What the line cost before instant savings, for all `qty` packs. */
  amount: number;
  /** Instant savings and coupons taken off this product, for all packs. */
  savings: number;
  /** Sold by weight: how much the line was for. `qty` is then 1. */
  weight?: { size: number; unit: Unit };
}

export interface ParsedReceipt {
  date?: string;
  /** Before tax. */
  subtotal?: number;
  total?: number;
  lines: ReceiptLine[];
  /** Lines with an amount that were not understood, shown so nothing is lost silently. */
  skipped: string[];
}

export const MAX_RECEIPT_LINES = 200;
export const MAX_CODES = 3000;

const cents = (n: number) => Math.round(n * 100) / 100;

// Tender, totals and other lines that carry an amount but are not a product.
const NOT_A_PRODUCT =
  /\b(SUB ?TOTAL|TOTAL|TAX|BALANCE|CHANGE|CASH|VISA|MASTER ?CARD|AMEX|DEBIT|CREDIT|DISCOVER|TENDER|APPROVED|AMOUNT|PAYMENT|AUTH|YOU SAVED|SAVINGS TOTAL|ITEMS SOLD|REWARDS?|POINTS|DEPOSIT|EBT)\b/i;

// An amount at the end of a line: "8.99", "$8.99", "3.00-", "-3.00", then optional tax flags.
const AMOUNT_AT_END = /(-?)\$?(\d{1,5}\.\d{2})(-?)(?:\s+[A-Z*]{1,2})?$/;

/** The receipt's grand total, not a subtotal, tax or savings total. */
const isTotal = (rest: string) => /\bTOTAL\b/i.test(rest) && !/SUB ?TOTAL|SAV|TAX|ITEMS/i.test(rest);

const QTY_LINE = /^(\d{1,2})\s*@\s*\$?(\d{1,5}\.\d{2})/;

// Sold by weight: "1.23 lb @ 0.59 /lb", "1.23 lb @ $0.59/lb 0.73 F".
const WEIGHT_LINE = /^(\d{1,3}\.\d{1,3})\s*(lb|kg|oz)s?\.?\s*(?:@|at)\s*\$?(\d{1,5}\.\d{2})\s*(?:(?:\/|per)\s*(?:lb|kg|oz)\b\.?)?/i;

/** Text read from a receipt, as an id that stays the same each time it is printed. */
export const codeFromText = (text: string) => text.toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);

const DATE = /\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/;

function readDate(text: string): string | undefined {
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/g)) {
    const [, mo, d, y] = m;
    const year = y!.length === 2 ? 2000 + Number(y) : Number(y);
    const month = Number(mo);
    const day = Number(d);
    if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000 || year > 2100) continue;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  return undefined;
}

interface Draft extends ReceiptLine {
  unit: number;
}

/**
 * Read a receipt's text. Handles Costco's layout ("E 1234567 KS EGGS 8.99 N",
 * instant savings as "345678 /1234567 3.00-") and receipts that print no item
 * numbers, where a savings line belongs to the product above it.
 */
export function parseReceipt(text: string): ParsedReceipt {
  const raw = text.replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const out: ParsedReceipt = { lines: [], skipped: [] };
  out.date = readDate(text);
  const drafts: Draft[] = [];
  const qtyHints: { at: number; qty: number; each: number; unit?: Unit }[] = [];
  // The line above, when it is words with no price: the name of what the next line weighs.
  let name = '';
  // Savings that name their product by number, applied once all products are read.
  const pointed: { code: string; amount: number; raw: string }[] = [];

  for (const line of raw) {
    const above = name;
    name = '';
    const w = WEIGHT_LINE.exec(line);
    if (w) {
      const weight = { size: Number(w[1]), unit: w[2]!.toLowerCase() as Unit };
      const paid = AMOUNT_AT_END.exec(line.slice(w[0].length).trim());
      if (above && paid && weight.size > 0) {
        const amount = Number(paid[2]);
        if (amount > 0) drafts.push({ code: codeFromText(above), text: above.slice(0, 80), qty: 1, amount, savings: 0, unit: amount, weight });
      } else qtyHints.push({ at: drafts.length, qty: weight.size, each: Number(w[3]), unit: weight.unit });
      continue;
    }
    const q = QTY_LINE.exec(line);
    const after = q ? line.slice(q[0].length).trim() : '';
    if (q && (!after || /^\$?\d{1,5}\.\d{2}-?(\s+[A-Z*]{1,2})?$/.test(after))) {
      qtyHints.push({ at: drafts.length, qty: Number(q[1]), each: Number(q[2]) });
      continue;
    }
    const m = AMOUNT_AT_END.exec(line);
    if (!m) { // headers, addresses, member number: nothing to price
      if (/[A-Za-z]{2}/.test(line)) name = line;
      continue;
    }
    const amount = Number(m[2]);
    const negative = m[1] === '-' || m[3] === '-';
    let rest = line.slice(0, m.index).trim();

    if (NOT_A_PRODUCT.test(rest)) {
      if (/SUB ?TOTAL/i.test(rest) && !negative) out.subtotal ??= amount;
      if (isTotal(rest) && !negative) out.total = amount;
      continue;
    }
    // A summary of savings already taken off the products above.
    if (!negative && /SAVINGS|SAVED|DISCOUNT|COUPON/i.test(rest)) continue;
    if (negative) {
      const ref = /\/\s*(\d{3,8})\b/.exec(rest);
      if (ref) pointed.push({ code: ref[1]!, amount, raw: line });
      else if (drafts.length) drafts[drafts.length - 1]!.savings = cents(drafts[drafts.length - 1]!.savings + amount);
      else out.skipped.push(line);
      continue;
    }
    // Inline "2 @ 4.99" before the description.
    let qty = 1;
    const inline = /^(\d{1,2})\s*@\s*\$?\d{1,5}\.\d{2}\s+/.exec(rest);
    if (inline) {
      qty = Number(inline[1]);
      rest = rest.slice(inline[0].length);
    }
    rest = rest.replace(/^[A-Z]\s+(?=\d{3,8}\s)/, ''); // Costco's leading "E" flag
    const num = /^(\d{3,8})\s+(.*)$/.exec(rest);
    const desc = (num ? num[2]! : rest).trim();
    if (!/[A-Za-z]{2}/.test(desc)) {
      out.skipped.push(line);
      continue;
    }
    const code = num ? num[1]! : codeFromText(desc);
    drafts.push({ code, text: desc.slice(0, 80), qty, amount, savings: 0, unit: cents(amount / qty) });
  }

  // "2 @ 4.99" on its own line belongs to the product it multiplies out to.
  for (const hint of qtyHints) {
    const near = [drafts[hint.at - 1], drafts[hint.at]].find(
      (d) => d && d.qty === 1 && !d.weight && Math.abs(d.amount - hint.qty * hint.each) < 0.02,
    );
    if (near && hint.unit) {
      if (hint.qty > 0) near.weight = { size: hint.qty, unit: hint.unit };
    } else if (near) {
      near.qty = hint.qty;
      near.unit = hint.each;
    }
  }

  for (const p of pointed) {
    const target = [...drafts].reverse().find((d) => d.code === p.code);
    if (target) target.savings = cents(target.savings + p.amount);
    else out.skipped.push(p.raw);
  }

  // The same product rung up again at the same price is one line with a bigger quantity.
  for (const d of drafts) {
    const same = !d.weight && out.lines.find((l) => l.code === d.code && !l.weight && Math.abs(l.amount / l.qty - d.unit) < 0.005);
    if (same && same.qty + d.qty <= 99) {
      same.qty += d.qty;
      same.amount = cents(same.amount + d.amount);
      same.savings = cents(same.savings + d.savings);
    } else {
      out.lines.push({ code: d.code, text: d.text, qty: d.qty, amount: d.amount, savings: d.savings, ...(d.weight ? { weight: d.weight } : {}) });
    }
  }
  // Savings bigger than the price are a misread, not a free product.
  for (const l of out.lines) if (l.savings >= l.amount) l.savings = 0;
  out.lines = out.lines.slice(0, MAX_RECEIPT_LINES);
  return out;
}

/** A pack size printed in the description, such as "48OZ", "2 LB", "40PK" or Amazon's "16 Ounce (Pack of 6)". */
const SIZE_IN_TEXT =
  /(\d+(?:\.\d+)?)\s?(FL\.? ?OZ|FLUID OUNCES?|OUNCES?|OZ|POUNDS?|LBS?|COUNT|CT|PK|PACK|GALLONS?|GAL|QUARTS?|QT|KILOGRAMS?|KG|MILLILITERS?|ML|LITERS?|LITRES?|L|GRAMS?|G)\b/i;

const WORD_UNITS: [RegExp, Unit][] = [
  [/^(FL\.?OZ|FLUIDOUNCES?)$/, 'fl oz'], [/^(OZ|OUNCES?)$/, 'oz'], [/^(LBS?|POUNDS?)$/, 'lb'],
  [/^(CT|PK|PACK|COUNT)$/, 'ct'], [/^(GAL|GALLONS?)$/, 'gal'], [/^(QT|QUARTS?)$/, 'qt'],
  [/^(KG|KILOGRAMS?)$/, 'kg'], [/^(G|GRAMS?)$/, 'g'], [/^(L|LITERS?|LITRES?)$/, 'l'],
];

export function sizeFromText(text: string): { size: number; unit: Unit } | undefined {
  const m = SIZE_IN_TEXT.exec(text);
  if (!m) {
    // "MILK GAL": one gallon, with the 1 left out.
    const gal = /\b(HALF )?GAL(?:LON)?\b/i.exec(text);
    return gal ? { size: gal[1] ? 0.5 : 1, unit: 'gal' } : undefined;
  }
  let size = Number(m[1]);
  const word = m[2]!.toUpperCase().replace(/\s/g, '');
  if (/^(ML|MILLILITERS?)$/.test(word)) return size > 0 ? { size: cents(size / 1000), unit: 'l' } : undefined;
  const unit = WORD_UNITS.find(([re]) => re.test(word))?.[1];
  if (!unit || !(size > 0) || !UNITS.includes(unit)) return undefined;
  // "16 Ounce (Pack of 6)" is 96 oz in all.
  const packs = /\(?\s*pack of (\d{1,3})\s*\)?/i.exec(text.slice(m.index + m[0].length));
  if (packs && unit !== 'ct' && Number(packs[1]) > 1) size = cents(size * Number(packs[1]));
  return { size, unit };
}

/** The price a linked receipt product gives, or null while it is not linked. */
export function codeOffer(code: StoreCode): Offer | null {
  if (!code.itemId || code.ignore) return null;
  const offer: Offer = { price: code.last.price, source: 'receipt', seen: code.last.date };
  if (code.last.per) Object.assign(offer, { size: 1, unit: code.last.per });
  else if (code.size && code.unit) Object.assign(offer, { size: code.size, unit: code.unit });
  // A receipt does not say when a sale ends, so it counts for that day only.
  if (code.last.sale !== undefined && code.last.sale < code.last.price) Object.assign(offer, { sale: code.last.sale, saleEnd: code.last.date });
  return offer;
}

/** Put a linked product's receipt price on its item, unless the item has a newer price there. */
export function applyCodeOffer(state: State, code: StoreCode): { itemId: string; priceKey: string } | null {
  const offer = codeOffer(code);
  const item = offer && state.items.find((i) => i.id === code.itemId);
  if (!offer || !item) return null;
  const now = item.offers[code.priceKey];
  if (now && now.seen > offer.seen) return null;
  // No size on the link: keep the one already saved for this item here.
  if (!offer.size && now?.size && now.unit) Object.assign(offer, { size: now.size, unit: now.unit });
  item.offers[code.priceKey] = offer;
  return { itemId: item.id, priceKey: code.priceKey };
}

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

/**
 * A price-book item made from a receipt's short description: Costco's "KS"
 * becomes the Kirkland brand and the pack size moves out of the name.
 */
export function itemFromText(text: string): { brand: string; product: string } {
  let rest = text.replace(SIZE_IN_TEXT, ' ').replace(/\(?\s*pack of \d+\s*\)?/i, ' ')
    .replace(/\s+/g, ' ').replace(/[\s,]+$/, '').trim();
  let brand = '';
  if (/^KS\b/i.test(rest)) {
    brand = 'Kirkland';
    rest = rest.replace(/^KS\s*/i, '');
  }
  return { brand, product: titleCase(rest || text).slice(0, 80) };
}

/** Whether text reaches a receipt's grand total, which is where a receipt ends. */
export const hasTotal = (text: string): boolean => text.split('\n').some((l) => kind(l.replace(/\s+/g, ' ').trim()) === 'total');

/** What a line is, for telling receipts apart. */
function kind(line: string): 'product' | 'total' | 'other' {
  const m = AMOUNT_AT_END.exec(line);
  if (!m) return 'other';
  const rest = line.slice(0, m.index).trim();
  if (NOT_A_PRODUCT.test(rest)) return isTotal(rest) && m[1] !== '-' && m[3] !== '-' ? 'total' : 'other';
  if (m[1] === '-' || m[3] === '-' || /SAVINGS|SAVED|DISCOUNT|COUPON/i.test(rest)) return 'other';
  return /[A-Za-z]{2}/.test(rest) ? 'product' : 'other';
}

/**
 * Split text holding several receipts (several pages, or a long saved page)
 * into one per receipt. Each receipt ends at its total. Its date may be printed
 * above its products (as on a store's website) or below its total (as on
 * paper); the first receipt shows which, and the rest are read the same way.
 */
export function splitReceipts(text: string): { text: string; date?: string }[] {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const kinds = lines.map(kind);
  const totals = kinds.flatMap((k, i) => (k === 'total' ? [i] : []));
  // Each receipt runs from just after the previous total to its own total.
  const parts: { start: number; end: number; first: number }[] = [];
  let start = 0;
  for (const t of totals) {
    const first = kinds.findIndex((k, i) => i >= start && i < t && k === 'product');
    if (first === -1) continue; // a second total line for the same receipt
    parts.push({ start, end: t, first });
    start = t + 1;
  }
  if (parts.length <= 1) return [{ text, date: readDate(text) }];
  parts[parts.length - 1]!.end = lines.length - 1;

  const datesIn = (from: number, to: number) =>
    lines.slice(Math.max(0, from), Math.max(0, to)).flatMap((l) => (DATE.test(l) ? [readDate(l)!] : [])).filter(Boolean);
  const onTop = datesIn(0, parts[0]!.first).length > 0;
  return parts.map((p, i) => {
    const next = parts[i + 1];
    const body = lines.slice(p.start, (next ? next.start : lines.length));
    const myTotal = totals.find((t) => t >= p.first) ?? p.end;
    const above = datesIn(p.start, p.first).at(-1);
    // Below its total, before the next receipt's products: the first date there.
    const below = datesIn(myTotal + 1, next ? next.first : lines.length)[0];
    const date = (onTop ? above ?? below : below ?? above) ?? datesIn(p.first, myTotal)[0];
    return { text: body.join('\n'), date };
  });
}

/** Every receipt in the text, each read on its own. */
export function parseReceipts(text: string): ParsedReceipt[] {
  return splitReceipts(text).map((r) => ({ ...parseReceipt(r.text), date: r.date ?? undefined }));
}
