import { itemLabel, withoutSizes } from './matching.ts';
import type { Item, Store } from './types.ts';

// Links to a store website's own search page. The person opens it in their own
// browser, signed in as themselves. Froogal only builds the address: it never
// loads or reads the page, and holds no store sign-in.

const SLOT = '{item}';
export const MAX_TEMPLATE = 300;
/** The word to search a store's site for, so its search address can be learned from the result. */
export const SAMPLE_WORD = 'milk';

const KNOWN: [RegExp, string][] = [
  [/costco/i, 'https://www.costco.com/s?keyword={item}'],
  [/stop\s*(&|and|n'?)\s*shop/i, 'https://stopandshop.com/product-search/{item}'],
  [/amazon/i, 'https://www.amazon.com/s?k={item}'],
  [/wal-?mart/i, 'https://www.walmart.com/search?q={item}'],
  [/^(super\s*)?target\b/i, 'https://www.target.com/s?searchTerm={item}'],
];

/** An https address with {item} in its path or query, never in its host, and no sign-in in it. */
export function validTemplate(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > MAX_TEMPLATE || !v.includes(SLOT) || /\s/.test(v)) return false;
  try {
    const url = new URL(v.replaceAll(SLOT, 'aa'));
    return url.protocol === 'https:' && !url.username && !url.password &&
      url.origin === new URL(v.replaceAll(SLOT, 'bb')).origin;
  } catch {
    return false;
  }
}

/** The search address known for a chain, if there is one. */
export const knownTemplate = (store: Pick<Store, 'chain' | 'name'>): string | undefined =>
  KNOWN.find(([re]) => re.test(store.chain || store.name))?.[1];

/** The search address for a price list: one the family set, or the known one for the chain. */
export function templateFor(stores: Store[], key: string): string | undefined {
  const group = stores.filter((s) => s.priceKey === key);
  const own = group.find((s) => validTemplate(s.searchUrl));
  return own?.searchUrl ?? group.map(knownTemplate).find((t) => t);
}

/** The words to search for. Sizes are left out, since stores sell different ones. */
export const searchWords = (item: Item): string =>
  withoutSizes(itemLabel(item)).replace(/\s+/g, ' ').trim().slice(0, 100) || itemLabel(item);

export function searchLink(stores: Store[], key: string, item: Item): string | undefined {
  return templateFor(stores, key)?.replaceAll(SLOT, encodeURIComponent(searchWords(item)));
}

/**
 * A template from what a person pastes: either one already holding {item}, or
 * the address of the store's results for the sample word.
 */
export function learnTemplate(pasted: string): string | undefined {
  const text = pasted.trim();
  if (text.includes(SLOT)) return validTemplate(text) ? text : undefined;
  const parts = /^(https:\/\/[^/?#]+)([/?].*)$/i.exec(text);
  if (!parts) return undefined;
  const template = parts[1] + parts[2]!.replace(new RegExp(`(?<![a-z])${SAMPLE_WORD}(?![a-z])`, 'gi'), SLOT);
  return validTemplate(template) ? template : undefined;
}
