import type { Item } from './types.ts';

// Matching never drops a word the shopper typed, apart from a pack size. That is
// what keeps "peanut butter" from becoming butter, and a named brand from becoming another.

const FILLER = new Set(['a', 'an', 'the', 'of', 'some', 'and']);

function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && /(ches|shes|xes|oes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 2 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

// A size typed after the name ("32oz", "1 gal", "1.5 lbs") says which pack,
// not which product, so it is not part of the match.
const SIZE_UNIT =
  'fl\\.?\\s*oz|fluid\\s+ounces?|oz|ounces?|lbs?|pounds?|kg|kilos?|kilograms?|g|grams?|' +
  'qts?|quarts?|gal|gallons?|ml|l|liters?|litres?|ct|count|pk|packs?|dozen|doz';
export const SIZE = new RegExp(
  `(?<![\\w.])(?:(?:\\d+(?:\\.\\d+)?|\\.\\d+)\\s*(?:${SIZE_UNIT})|(?:a|half)\\s+(?:dozen|gal|gallons?))(?![\\w%])\\.?`,
  'gi',
);

/** The text without size hints. */
export const withoutSizes = (text: string): string => text.replace(SIZE, ' ');

/**
 * "2 fage" is two packs of fage. "1 gal milk" is one gallon, not one "gal milk":
 * a size stays in the text, where matching skips it.
 */
export function parseLine(raw: string): { qty: number; text: string } {
  const text = raw.trim();
  const m = text.match(/^(\d{1,2})(?:\s*x\s+|\s+)(.+)$/i);
  const count = m && withoutSizes(text).trimStart().startsWith(m[1]!);
  return {
    qty: count ? Math.max(1, Number(m[1])) : 1,
    text: (count ? m[2]! : text).slice(0, 120),
  };
}

export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9%]+/g, ' ')
    .split(' ')
    .filter((w) => w && !FILLER.has(w))
    .map(stem);
}

export const itemLabel = (it: Item): string =>
  [it.brand, it.variant, it.product].filter(Boolean).join(' ') || 'Unnamed item';

export type Match =
  | { kind: 'match'; items: Item[]; branded: boolean }
  | { kind: 'ambiguous'; items: Item[] }
  | { kind: 'none' };

const within = (part: string[], whole: Set<string>) => part.length > 0 && part.every((w) => whole.has(w));

export function matchItems(text: string, items: Item[]): Match {
  const query = words(withoutSizes(text));
  if (!query.length) return { kind: 'none' };
  const asked = new Set(query);

  const full: { item: Item; branded: boolean }[] = [];
  const partial: Item[] = [];

  for (const item of items) {
    const brand = words(item.brand);
    const product = words(item.product);
    const aliases = item.aliases.split(',').map(words).filter((a) => a.length);
    const known = new Set([...brand, ...product, ...words(item.variant), ...aliases.flat()]);
    if (!query.every((w) => known.has(w))) continue;

    const branded = within(brand, asked);
    const named = branded || within(product, asked) || aliases.some((a) => within(a, asked));
    if (named) full.push({ item, branded });
    else partial.push(item);
  }

  if (!full.length) return partial.length ? { kind: 'ambiguous', items: partial } : { kind: 'none' };

  // A named brand narrows to that brand.
  const anyBranded = full.some((f) => f.branded);
  let found = anyBranded ? full.filter((f) => f.branded) : full.filter((f) => f.item.genericOk);
  if (!found.length) return { kind: 'ambiguous', items: full.map((f) => f.item) };

  const products = new Set(found.map((f) => words(f.item.product).join(' ')));
  if (products.size > 1) return { kind: 'ambiguous', items: found.map((f) => f.item) };
  return { kind: 'match', items: found.map((f) => f.item), branded: anyBranded };
}
