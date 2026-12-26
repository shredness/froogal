import { titleSize } from './amazon.ts';
import { withoutSizes, words } from './matching.ts';
import { baseFactor, baseUnit } from './pricing.ts';
import { sizeFromText } from './receipts.ts';
import type { Unit } from './types.ts';

// The price and pack size from a product page the person opened in their own
// browser, copied (select all, copy) and pasted. Only that text is read;
// Froogal never loads a store's page.

const SIZE_PHRASE = /\d+(?:\.\d+)?\s?(?:fl\.? ?oz|fluid ounces?|ounces?|oz|pounds?|lbs?|count|ct|grams?|kilograms?|kg|liters?|litres?|ml|gallons?|quarts?)\b(?:\s*\(pack of \d+\))?/i;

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

// "($0.41 / Ounce)", "$0.41$0.41/Fl Oz", "$1.10 / 100 g", "$0.25/oz", "$0.25 per oz", "24.9 ¢/oz".
const UNIT_PRICE = /(?:\$(\d{1,4}\.\d{2,3})(?:\$\d{1,4}\.\d{2,3})?|(\d{1,3}(?:\.\d+)?)\s?¢)\s*(?:\/|\bper\b)\s*(?:(\d+(?:\.\d+)?)\s*)?(fl\.? ?oz|fluid ounces?|ounces?|oz|pounds?|lbs?|kilograms?|kg|grams?|g|liters?|litres?|l|quarts?|qt|gallons?|gal|counts?|ct|each|ea|items?|units?|sheets?|loads?)\b/gi;
const PRICE = /(?:\b(\d{1,2})\s?(?:for|\/)\s?)?\$(\d{1,4})(\.\d{2})?(?![\d,]|\.\d)/gi;

// What stands right before a dollar amount that is not what the product costs now.
const WAS_BEFORE = /\b(was|reg(ular)?\.?( price)?|orig(inal)?\.?( price)?|compare at|online price)\s*:?\s*$/i;
const NOT_BEFORE = /(\b(save|savings?|less|over|above|under|orders? of|coupon|list price|list|subtotal|total|cart|minimum|spend|up to)\s*:?\s*|(^|\s)[-–−])$/i;
const NOT_AFTER = /^\s*(off\b|savings?\b|manufacturer|gift card|credit\b|coupon)/i;

/** A unit price further than this from the price belongs to another product on the page. */
const NEAR = 400;

export interface PagePrice {
  /** What it costs now. */
  price: number;
  /** The regular price, when the page shows the product marked down. */
  was?: number;
  size?: number;
  unit?: Unit;
  /** What the page itself says the unit price is, per one of the unit it names. */
  unitPrice?: number;
  /** The line of the page that names the product. Only when an item name was given. */
  title?: string;
  /** The size in the name and the page's unit price do not agree. */
  unsureSize?: true;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/** Where the page names the product: the line sharing most words with the item, one with a pack size first. */
function titleAt(lines: string[], name: string): number {
  const asked = new Set(words(withoutSizes(name)));
  if (!asked.size) return -1;
  let best = -1;
  let top = 0;
  lines.forEach((line, i) => {
    if (line.length > 300) return;
    const has = new Set(words(line));
    const share = [...asked].filter((w) => has.has(w)).length / asked.size;
    const score = share + (share >= 0.6 && titleSize(line) ? 0.05 : 0);
    if (share >= 0.6 && score > top) [best, top] = [i, score];
  });
  return best;
}

interface Amount { at: number; value: number; kind: 'now' | 'was' }

function amounts(t: string, skip: { at: number; end: number }[]): Amount[] {
  const out: Amount[] = [];
  for (const m of t.matchAll(PRICE)) {
    const at = m.index;
    // "2 for $5" is $2.50 each. Whole dollars anywhere else are offers and thresholds.
    const n = Number(m[1] ?? 1);
    if (!m[3] && !m[1]) continue;
    const dollar = at + m[0].indexOf('$');
    if (skip.some((s) => dollar >= s.at && dollar < s.end)) continue;
    const before = t.slice(Math.max(0, at - 30), at);
    const value = cents(Number(m[2] + (m[3] ?? '')) / (n || 1));
    if (!(value > 0) || NOT_AFTER.test(t.slice(at + m[0].length)) || (!m[1] && NOT_BEFORE.test(before))) continue;
    out.push({ at, value, kind: WAS_BEFORE.test(before) ? 'was' : 'now' });
  }
  return out;
}

/** The pack size, from the page's unit price and the sizes it prints. */
function sizeOf(price: number, per: number, step: number, unit: Unit, printed: ReturnType<typeof titleSize>[]) {
  const derived = price / per;
  // A unit price rounded to the cent says little about a cheap unit: $0.02 may be $0.015 to $0.025.
  const slack = Math.max(0.05, step / per);
  const fits = printed.find((s) => {
    if (!s) return false;
    // Amazon prints "/ Ounce" for drinks too.
    const same = baseUnit(s.unit) === baseUnit(unit) || (unit === 'oz' && baseUnit(s.unit) === 'fl oz');
    return same && Math.abs((s.size * baseFactor(s.unit)) / (derived * baseFactor(unit)) - 1) < slack;
  });
  if (fits) return fits;
  return { size: unit === 'ct' ? Math.round(derived) : Math.round(derived * 10) / 10, unit };
}

/**
 * The price, and the pack size behind it, from a pasted product page. With the
 * item's `name`, reading starts at the line that names it, so a cart total or
 * another product above it is passed over. The pack size comes from the unit
 * price the page prints; a size printed in the name wins when it agrees.
 */
export function pagePrice(text: string, name = ''): PagePrice | undefined {
  // Some sites split a price into pieces when copied: "$", "12", ".99".
  const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
  const lines = text.replace(/\$\s*(\d{1,4})\s*\.\s*(\d{2,3})(?!\d)/g, '$$$1.$2').replace(/\$\s+(?=\d)/g, '$').split('\n').map(tidy).filter(Boolean);
  const i = titleAt(lines, name);
  const title = i >= 0 ? lines[i] : undefined;
  // Some pages print the price above the name, so the whole page is the fallback.
  const got = (i >= 0 && read(lines.slice(i).join(' '), title)) || read(lines.join(' '), title);
  return got && { ...got, ...(title ? { title: title.slice(0, 160) } : {}) };
}

function read(t: string, title: string | undefined): PagePrice | undefined {
  const units = [...t.matchAll(UNIT_PRICE)].map((m) => {
    const digits = (m[1] ?? m[2])!;
    const scale = (m[1] ? 1 : 0.01) / (m[3] ? Number(m[3]) : 1);
    const step = 0.5 * 10 ** -(digits.split('.')[1]?.length ?? 0) * scale;
    return { at: m.index, end: m.index + m[0].length, per: Number(digits) * scale, step, unit: unitOf(m[4]!)!, amount: Number(m[3] ?? 1) };
  }).filter((u) => u.per > 0);
  const all = amounts(t, units);
  const now = all.filter((a) => a.kind === 'now');
  const first = now[0] ?? all[0];
  const named = title ? titleSize(title) : undefined;
  let u: (typeof units)[number] | undefined = units[0];

  if (u && (!first || first.at > u.at)) {
    // The unit price comes first: the pack price follows it, or it is sold by weight.
    const pack = now.find((a) => a.at > u!.at && a.at - u!.at < 80 && a.value > u!.per);
    if (!pack) {
      const price = cents(u.per * u.amount);
      if (u.unit === 'ct') return named ? { price, ...named } : { price, size: 1, unit: 'ct' };
      return { price, size: u.amount, unit: u.unit, unitPrice: Math.round(u.per * 1000) / 1000 };
    }
    return finish(pack);
  }
  if (!first) return undefined;
  if (u && u.at - first.at > NEAR) u = undefined;
  // The pack price is the last one printed before the unit price.
  return finish(u ? now.filter((a) => a.at < u!.at).at(-1) ?? first : first);

  function finish(price: Amount): PagePrice {
    const was = all.find((a) => a.kind === 'was' && Math.abs(a.at - price.at) < 200 && a.value > price.value);
    const base = { price: price.value, ...(was ? { was: was.value } : {}) };
    if (!u) return { ...base, ...(named ?? (title ? sizeFromText(t.slice(0, NEAR)) : sizeFromText(t))) };
    // "$3.99 / ea" next to $3.99 says nothing about what is in the pack.
    if (u.unit === 'ct' && Math.abs(price.value - u.per) < 0.005 && named) return { ...base, ...named };
    const printed = [named, ...[...t.matchAll(new RegExp(SIZE_PHRASE.source, 'gi'))].map((m) => sizeFromText(m[0]))];
    const size = sizeOf(price.value, u.per, u.step, u.unit, printed);
    if (!(size.size > 0)) return base;
    return { ...base, ...size, unitPrice: Math.round(u.per * 1000) / 1000, ...(named && size !== named ? { unsureSize: true as const } : {}) };
  }
}
