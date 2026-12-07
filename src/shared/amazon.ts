import { MAX_RECEIPT_LINES, sizeFromText, type ParsedReceipt, type ReceiptLine } from './receipts.ts';
import type { Unit } from './types.ts';

// Amazon, without signing in. Order history comes from the file Amazon sends
// when the person asks for their data (Account, Manage your data, Request your
// data, Your Orders): "Your Amazon Orders/Order History.csv" inside a ZIP
// (Retail.OrderHistory.1.csv in older ones). Current prices
// come from a product page the person opened and copied themselves. Froogal
// never fetches anything from Amazon.

/** Rows of a CSV file, quotes and line breaks inside quotes handled. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

// Headers of the data request's "Your Amazon Orders/Order History.csv" (2025
// on), of the older Retail.OrderHistory.1.csv, and of the Order History Reports.
const COLUMNS = {
  order: ['Order ID'],
  date: ['Order Date'],
  asin: ['ASIN', 'ASIN/ISBN'],
  name: ['Product Name', 'Title'],
  qty: ['Original Quantity', 'Quantity'],
  price: ['Unit Price', 'Purchase Price Per Unit'],
  discount: ['Total Discounts'],
  status: ['Order Status'],
  department: ['Department', 'Category'],
  currency: ['Currency'],
} as const;

/** True when the text is an Amazon order history CSV. */
export const isAmazonOrders = (text: string) => {
  const head = text.slice(0, 2000);
  return /Order ID/.test(head) && /ASIN/.test(head) && /(Product Name|Title)/.test(head);
};

function isoDate(v: string): string | undefined {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v.trim());
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})/.exec(v.trim());
  if (!us) return undefined;
  const year = us[3]!.length === 2 ? 2000 + Number(us[3]) : Number(us[3]);
  return `${year}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}`;
}

/** A number as Amazon writes it: "12.99", "$12.99", or "'-2.24'" with the quotes a spreadsheet would keep. */
const amountOf = (v: string) => {
  const n = Number(v.replace(/[$,'"\s]/g, ''));
  return Number.isFinite(n) ? n : undefined;
};
const money = (v: string) => {
  const n = amountOf(v);
  return n !== undefined && n > 0 ? n : undefined;
};
const cents = (n: number) => Math.round(n * 100) / 100;

// ---- pack size from a product title ----

type Kind = 'weight' | 'count' | 'pack';
const SIZE_WORDS: [RegExp, Unit | 'ml' | 'dozen' | 'pack', Kind][] = [
  [/^(fl\.?\s?oz\.?|fluid\s?ounces?)$/i, 'fl oz', 'weight'],
  [/^(oz\.?|ounces?)$/i, 'oz', 'weight'],
  [/^(lbs?\.?|pounds?)$/i, 'lb', 'weight'],
  [/^(kg|kilograms?)$/i, 'kg', 'weight'],
  [/^(g|grams?)$/i, 'g', 'weight'],
  [/^(ml|milliliters?|millilitres?)$/i, 'ml', 'weight'],
  [/^(l|liters?|litres?)$/i, 'l', 'weight'],
  [/^(qt|quarts?)$/i, 'qt', 'weight'],
  [/^(gal|gallons?)$/i, 'gal', 'weight'],
  [/^dozen$/i, 'dozen', 'count'],
  [/^(pack|pk|packs)$/i, 'pack', 'pack'],
  [/^(count|ct|pieces?|pcs?|pc|slices?|tablets?|eggs|bars|rolls|pods|k-cups?|capsules|sheets|tea bags|bags|cans|bottles|pouches)$/i, 'ct', 'count'],
];
// A number and a unit: "16 oz", "16oz.", "18-Ounces", "64, Fl Oz", "6 Pack", "12-count".
const SIZE_TOKEN = /(\d+(?:\.\d+)?)(?:\s*-\s*|\s*,\s*(?=fl\b)|\s*)(fl\.?\s?oz\.?|fluid\s?ounces?|ounces?|oz\.?|pounds?|lbs?\.?|kilograms?|kg|grams?|g|milliliters?|millilitres?|ml|liters?|litres?|l|quarts?|qt|gallons?|gal|dozen|packs?|pk|count|ct|pieces?|pcs?|pc|slices?|tablets?|eggs|bars|rolls|pods|k-cups?|capsules|sheets|tea bags|bags|cans|bottles|pouches)(?![a-z])/gi;
// "10g Protein", "0g Sugar": nutrition, not the pack.
const NUTRITION_AFTER = /^\s*(of\s+)?(protein|sugars?|fiber|fibre|carbs?|net\s+carbs|fat|sodium|caffeine|calories|collagen)\b/i;
// A single piece of produce or a bunch: "One Medium", "1 Each", "One Bunch".
const ONE_PIECE = /\b(one|1)\s+(banded\s+)?(small|medium|large|bunch|head|each|count|bulb|pint|ear|stalk)\b/i;

interface Token { at: number; end: number; n: number; unit: Unit | 'ml' | 'dozen' | 'pack'; kind: Kind }

function tokens(title: string): Token[] {
  const out: Token[] = [];
  for (const m of title.matchAll(SIZE_TOKEN)) {
    const word = m[2]!.replace(/\s+/g, ' ');
    const hit = SIZE_WORDS.find(([re]) => re.test(word));
    if (!hit) continue;
    const n = Number(m[1]);
    const at = m.index!;
    const end = at + m[0].length;
    // "Count/Pound" is a grade, "with 11g", "Up to 80" are not the pack.
    if (!(n > 0) || title[end] === '/' || NUTRITION_AFTER.test(title.slice(end)) || /\b(with|up to|approx\.?)\s*$/i.test(title.slice(0, at))) continue;
    if (hit[2] !== 'weight' && !Number.isInteger(n)) continue;
    out.push({ at, end, n, unit: hit[1], kind: hit[2] });
  }
  return out;
}

/**
 * The whole pack an Amazon title describes, as one size and unit: "16.9 oz
 * Bottles (Pack of 24)" is 405.6 oz, "1.4 Ounce, 12 Count" is 16.8 oz, "Brownies, 11.4 oz (12 ct)" stays 11.4 oz, "1 Dozen" is
 * 12 ct and "Lemon, One Medium" is 1 ct. Nutrition such as "10g Protein" is
 * not a size.
 */
export function titleSize(title: string): { size: number; unit: Unit } | undefined {
  const t = title.replace(/\s+/g, ' ');
  const all = tokens(t);
  const weights = all.filter((x) => x.kind === 'weight');
  const counts = all.filter((x) => x.kind === 'count');
  // How many packs: "(Pack of 6)", "6-Pack", "x 4", "12 x 16 oz".
  let packs = 1;
  const packOf = /\bpack of (\d{1,3})\b/i.exec(t);
  const main = weights[0];
  // "32oz Cartons, 12-Pack" multiplies; "String Cheese (6 Pack), 6 oz" is already the whole pack.
  const nPack = all.find((x) => x.kind === 'pack' && (!main || x.at > main.end));
  const times = main && (/^\s*(?:[a-z]+\s+)?[x×]\s*(\d{1,3})\b/i.exec(t.slice(main.end)) ?? /\b(\d{1,3})\s*[x×]\s*$/i.exec(t.slice(0, main.at)));
  if (packOf) packs = Number(packOf[1]);
  else if (nPack) packs = nPack.n;
  else if (times) packs = Number(times[1]);
  if (!(packs >= 1 && packs <= 200)) packs = 1;

  if (main) {
    // "1.4 Ounce, 12 Count": the count multiplies. "11.4 oz (12 ct)" and
    // "60 oz. Box, 2-count 30 oz. Cartons" are pieces inside the one pack.
    const next = counts.find((c) => c.at > main.end);
    if (packs === 1 && next && /^[\s.]*[,–-]\s*$/.test(t.slice(main.end, next.at)) && next.unit === 'ct') {
      const later = weights.find((w) => w.at > next.end);
      if (!(later && Math.abs(later.n * next.n - main.n) < 0.05 * main.n)) packs = next.n;
    }
    let size = main.n * packs;
    let unit = main.unit as Unit | 'ml';
    if (unit === 'ml') {
      size /= 1000;
      unit = 'l';
    }
    return { size: Math.round(size * 1000) / 1000, unit: unit as Unit };
  }
  const count = counts[0];
  if (count) return { size: (count.unit === 'dozen' ? 12 * count.n : count.n) * (nPack && nPack.at > count.at || packOf ? packs : 1), unit: 'ct' };
  if (packs > 1) return { size: packs, unit: 'ct' };
  if (ONE_PIECE.test(t)) return { size: 1, unit: 'ct' };
  return undefined;
}

const fmt = (s: { size: number; unit: Unit }) => `${Math.round(s.size * 1000) / 1000} ${s.unit}`;

// Brand notes and packaging notes that are not part of the product's name.
const NOISE = /\s*\((?:previously|packaging|package may|formerly|frozen\)?)[^)]*\)?/gi;

/**
 * A long Amazon title as a short description that ends with the whole pack's
 * size, so it reads the same way as a receipt line: "Quaker Old Fashioned
 * Oats, Heart Healthy, 42 Ounce (Pack of 2)" becomes "Quaker Old Fashioned
 * Oats, 84 oz". A store brand stays with the product after it: "Amazon
 * Grocery, Yellow Onions, 3 Lb" is "Amazon Grocery, Yellow Onions, 3 lb".
 */
export function shortTitle(title: string, size = titleSize(title)): string {
  const t = title.replace(/\s+/g, ' ').replace(NOISE, '').trim();
  const parts = t.split(/,| [-–|] | \| |\|/).map((p) => p.trim()).filter(Boolean);
  // Leave out parts that are only a size, a count, "One Medium" or "10g Protein".
  const named = parts.filter((p) => !(tokens(p).length && p.replace(SIZE_TOKEN, '').replace(/[\s.()x×-]|pack of \d+|bag|box|jug/gi, '') === '') && !/^(one|1)\s+\w+$/i.test(p) && !/^\d+(\.\d+)?\s?m?g\b/i.test(p));
  let head = '';
  for (const p of named.length ? named : parts) {
    // A short first part is usually the brand ("365 by Whole Foods Market"): keep the product after it.
    if (head.length > 30 || (head && named.length < 2)) break;
    head = head ? `${head}, ${p}` : p;
  }
  head = cut(head.replace(/\s*\(([^)]*)\)?/g, (m, inner: string) => (tokens(inner).length ? '' : m)), 60);
  if (!size) return head;
  // The size at the end is the one read back later, so nothing before it may look like one.
  const back = sizeFromText(`${head}, ${fmt(size)}`);
  if (back?.size !== Math.round(size.size * 1000) / 1000 || back.unit !== size.unit) head = head.replace(new RegExp(SIZE_TOKEN.source, 'gi'), '').replace(/\s+/g, ' ').replace(/[\s,(-]+$/, '').trim();
  return `${head}, ${fmt(size)}`;
}

/** Text no longer than `max`, cut between words. */
function cut(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t.replace(/[\s,]+$/, '');
  const at = t.lastIndexOf(' ', max);
  return t.slice(0, at > max / 2 ? at : max).replace(/[\s,&(-]+$/, '');
}
const SIZE_PHRASE = /\d+(?:\.\d+)?\s?(?:fl\.? ?oz|fluid ounces?|ounces?|oz|pounds?|lbs?|count|ct|grams?|kilograms?|kg|liters?|litres?|ml|gallons?|quarts?)\b(?:\s*\(pack of \d+\))?/i;

export interface AmazonImport {
  receipts: ParsedReceipt[];
  /** Orders read in all, before the filters. */
  orders: number;
  /** Lines left out because they had no pack size in the title. */
  unsized: number;
  /** Lines left out because Amazon files them outside its Grocery department. */
  notGrocery: number;
  /** Lines never delivered (quantity 0) or cancelled. */
  notDelivered: number;
  /** Lines in another currency, such as orders on amazon.co.uk. */
  otherCurrency: number;
}

/** A department that sells food and household groceries. */
const GROCERY = /^(grocery|grocery & gourmet food|gourmet food|amazon fresh|whole foods)$/i;

/**
 * Orders from an Amazon order history CSV, one receipt per order, ASIN as the
 * product code. Cancelled and undelivered lines are left out, and so are lines
 * in a currency other than the first one seen. `groceryOnly` keeps the
 * Grocery department (when the file has one); `since` keeps orders on or
 * after that date; `sizedOnly` keeps lines whose title gives a pack size.
 */
export function amazonOrders(text: string, opts: { since?: string; sizedOnly?: boolean; groceryOnly?: boolean } = {}): AmazonImport {
  const rows = csvRows(text);
  const header = rows.shift() ?? [];
  const col = (names: readonly string[]) => {
    for (const n of names) {
      const i = header.findIndex((h) => h.trim() === n);
      if (i >= 0) return i;
    }
    return -1;
  };
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, names]) => [k, col(names)])) as Record<keyof typeof COLUMNS, number>;
  const out: AmazonImport = { receipts: [], orders: 0, unsized: 0, notGrocery: 0, notDelivered: 0, otherCurrency: 0 };
  if (at.order < 0 || at.name < 0 || at.price < 0) return out;
  const groceryOnly = opts.groceryOnly !== false && at.department >= 0;
  let currency: string | undefined;
  const orders = new Map<string, ParsedReceipt>();
  for (const r of rows) {
    const get = (i: number) => (i >= 0 ? r[i] ?? '' : '');
    const id = get(at.order).trim();
    if (!id) continue;
    let receipt = orders.get(id);
    if (!receipt) {
      receipt = { date: isoDate(get(at.date)), lines: [], skipped: [] };
      orders.set(id, receipt);
    }
    const rawQty = get(at.qty).trim();
    if (/cancel/i.test(get(at.status)) || rawQty === '0') {
      out.notDelivered++;
      continue;
    }
    const cur = get(at.currency).trim().toUpperCase();
    if (cur) {
      currency ??= cur;
      if (cur !== currency) {
        out.otherCurrency++;
        continue;
      }
    }
    if (groceryOnly && !GROCERY.test(get(at.department).trim())) {
      out.notGrocery++;
      continue;
    }
    const title = get(at.name).trim();
    const each = money(get(at.price));
    const qty = Math.min(99, Math.max(1, Math.round(Number(rawQty) || 1)));
    if (!title || each === undefined) {
      if (title) receipt.skipped.push(title.slice(0, 120));
      continue;
    }
    if (/\b(bag|bottle|delivery|service) fee\b|\bgift card\b|\btip\b/i.test(title)) continue;
    const size = titleSize(title);
    if (opts.sizedOnly && !size) {
      out.unsized++;
      continue;
    }
    const asin = get(at.asin).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const text = shortTitle(title, size);
    const amount = cents(each * qty);
    // Total Discounts is negative: promotions and Subscribe & Save taken off this line.
    const off = -(amountOf(get(at.discount)) ?? 0);
    const savings = off > 0 && off < amount ? cents(off) : 0;
    const line: ReceiptLine = { code: asin || text.toUpperCase().slice(0, 40), text, qty, amount, savings };
    // The same product twice in one order (split shipments) is one line.
    const same = receipt.lines.find((l) => l.code === line.code && Math.abs(l.amount / l.qty - each) < 0.005);
    if (same && same.qty + qty <= 99) {
      same.qty += qty;
      same.amount = cents(same.amount + amount);
      same.savings = cents(same.savings + savings);
    } else receipt.lines.push(line);
  }
  out.orders = orders.size;
  out.receipts = [...orders.values()]
    .filter((o) => o.lines.length && (!opts.since || !o.date || o.date >= opts.since))
    .map((o) => ({ ...o, lines: o.lines.slice(0, MAX_RECEIPT_LINES) }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  return out;
}

// ---- price check from a copied product page ----

const UNIT_WORDS: [RegExp, Unit][] = [
  [/^(fl\.? ?oz|fluid ounces?)$/i, 'fl oz'],
  [/^(oz|ounces?)$/i, 'oz'],
  [/^(lbs?|pounds?)$/i, 'lb'],
  [/^(kg|kilograms?)$/i, 'kg'],
  [/^(g|grams?)$/i, 'g'],
  [/^(l|liters?|litres?)$/i, 'l'],
  [/^(qt|quarts?)$/i, 'qt'],
  [/^(gal|gallons?)$/i, 'gal'],
  [/^(ct|counts?|each|ea|items?|units?|sheets?|loads?)$/i, 'ct'],
];
const unitOf = (word: string) => UNIT_WORDS.find(([re]) => re.test(word.trim()))?.[1];

// "($0.41 / Ounce)", "$0.41$0.41/Fl Oz", "$1.10 / 100 g", "$0.25/oz".
const UNIT_PRICE = /\$(\d{1,4}\.\d{2})(?:\$\d{1,4}\.\d{2})?\s*\/\s*(?:(\d+(?:\.\d+)?)\s*)?(fl\.? ?oz|fluid ounces?|ounces?|oz|pounds?|lbs?|kilograms?|kg|grams?|g|liters?|litres?|l|quarts?|qt|gallons?|gal|counts?|ct|each|ea|items?|units?|sheets?|loads?)\b/i;
const PRICE = /\$(\d{1,4}\.\d{2})/g;

export interface PagePrice {
  price: number;
  size?: number;
  unit?: Unit;
  /** What the page itself says the unit price is, per one `unit`. */
  unitPrice?: number;
}

/**
 * The price, and the pack size behind it, from a product page the person
 * copied (select all, copy) and pasted. The pack size comes from the unit
 * price the page prints; a size printed on the page wins when it agrees.
 */
export function pagePrice(text: string): PagePrice | undefined {
  const t = text.replace(/\s+/g, ' ');
  const u = UNIT_PRICE.exec(t);
  if (!u) {
    const first = PRICE.exec(t);
    PRICE.lastIndex = 0;
    if (!first) return undefined;
    const size = sizeFromText(t);
    return { price: Number(first[1]), ...size };
  }
  const unit = unitOf(u[3]!);
  const per = Number(u[1]) / (u[2] ? Number(u[2]) : 1);
  // The pack price is the last price printed before the unit price.
  const before = [...t.slice(0, u.index).matchAll(PRICE)].map((m) => Number(m[1]));
  const price = before.at(-1);
  if (price === undefined || !unit || !(per > 0)) return price === undefined ? undefined : { price };
  const derived = price / per;
  const printed = [...t.matchAll(new RegExp(SIZE_PHRASE.source, 'gi'))]
    .map((m) => sizeFromText(m[0]))
    .find((s) => s && s.unit === unit && Math.abs(s.size / derived - 1) < 0.05);
  const size = printed?.size ?? (unit === 'ct' ? Math.round(derived) : Math.round(derived * 10) / 10);
  return size > 0 ? { price, size, unit, unitPrice: Math.round(per * 1000) / 1000 } : { price };
}
