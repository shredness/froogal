import { MAX_RECEIPT_LINES, sizeFromText, type ParsedReceipt } from './receipts.ts';
import type { Unit } from './types.ts';

// Amazon, without signing in. Order history comes from the file Amazon sends
// when the person asks for their data (Account, Manage your data, Request your
// data, Your Orders): Retail.OrderHistory.1.csv inside a ZIP. Current prices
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

// The data request's headers, then the older Order History Reports' names.
const COLUMNS = {
  order: ['Order ID'],
  date: ['Order Date'],
  asin: ['ASIN', 'ASIN/ISBN'],
  name: ['Product Name', 'Title'],
  qty: ['Quantity'],
  price: ['Unit Price', 'Purchase Price Per Unit'],
  status: ['Order Status'],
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

const money = (v: string) => {
  const n = Number(v.replace(/[$,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/**
 * A long Amazon title as a short description that still carries the pack
 * size: "Brand Organic Oats, Old Fashioned, 42 Ounce (Pack of 2)" becomes
 * "Brand Organic Oats, 42 Ounce (Pack of 2)".
 */
export function shortTitle(title: string): string {
  const t = title.replace(/\s+/g, ' ').trim();
  const head = t.split(/,| - | \| /)[0]!.trim().slice(0, 50);
  const size = SIZE_PHRASE.exec(t)?.[0];
  return (size && !head.includes(size) ? `${head}, ${size}` : head).slice(0, 80);
}
const SIZE_PHRASE = /\d+(?:\.\d+)?\s?(?:fl\.? ?oz|fluid ounces?|ounces?|oz|pounds?|lbs?|count|ct|grams?|kilograms?|kg|liters?|litres?|ml|gallons?|quarts?)\b(?:\s*\(pack of \d+\))?/i;

export interface AmazonImport {
  receipts: ParsedReceipt[];
  /** Orders read in all, before the filters. */
  orders: number;
  /** Lines left out because they had no pack size in the title. */
  unsized: number;
}

/**
 * Orders from an Amazon order history CSV, one receipt per order, ASIN as the
 * product code. Cancelled lines are left out. `since` keeps orders on or after
 * that date; `sizedOnly` keeps lines whose title prints a pack size, which
 * leaves out most things that are not groceries.
 */
export function amazonOrders(text: string, opts: { since?: string; sizedOnly?: boolean } = {}): AmazonImport {
  const rows = csvRows(text);
  const header = rows.shift() ?? [];
  const col = (names: readonly string[]) => header.findIndex((h) => names.includes(h.trim()));
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, names]) => [k, col(names)])) as Record<keyof typeof COLUMNS, number>;
  const out: AmazonImport = { receipts: [], orders: 0, unsized: 0 };
  if (at.order < 0 || at.name < 0 || at.price < 0) return out;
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
    if (/cancel/i.test(get(at.status))) continue;
    const title = get(at.name).trim();
    const each = money(get(at.price));
    const qty = Math.min(99, Math.max(1, Math.round(Number(get(at.qty)) || 1)));
    if (!title || each === undefined) {
      if (title) receipt.skipped.push(title.slice(0, 120));
      continue;
    }
    if (opts.sizedOnly && !sizeFromText(title)) {
      out.unsized++;
      continue;
    }
    const asin = get(at.asin).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const text = shortTitle(title);
    receipt.lines.push({ code: asin || text.toUpperCase().slice(0, 40), text, qty, amount: Math.round(each * qty * 100) / 100, savings: 0 });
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
