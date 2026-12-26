import { pagePrice, type PagePrice } from '../shared/page.ts';
import { keyLabel } from '../shared/pricing.ts';
import { knownTemplate, learnTemplate, MAX_TEMPLATE, SAMPLE_WORD, searchLink, templateFor } from '../shared/storesearch.ts';
import type { Item, State } from '../shared/types.ts';
import { itemLabel } from '../shared/matching.ts';
import { button, field, h, money, openDialog } from './dom.ts';
import { dispatch, view } from './store.ts';

// Looking a price up on a store's own website. A link opens the store's search
// in the person's own browser; they copy the product page and paste it here.
// Froogal never opens, reads or signs in to the store page itself.

/** One "Check at" link per store. `went` runs once the link has opened. */
export function checkLinks(state: State, item: Item, keys: string[], went: (key: string) => void, back: () => void): HTMLElement {
  return h('div', { class: 'row' }, ...keys.map((key) => {
    const name = keyLabel(state.stores, key);
    const href = searchLink(state.stores, key, item);
    if (!href) return button(`Set up search at ${name}`, () => editSearch(key, back));
    return h('a', {
      class: 'btn', href, target: '_blank', rel: 'noopener noreferrer',
      // The page is redrawn only after the browser has followed the link.
      onclick: () => setTimeout(() => went(key)),
    }, `Check at ${name} ↗`);
  }));
}

export function siteNote(state: State, key: string): string {
  const is = (re: RegExp) => state.stores.some((s) => s.priceKey === key && re.test(s.chain || s.name));
  if (is(/costco/i)) return 'costco.com prices can differ from the warehouse, and are often higher. If another store beats this price, the list says to check the Costco shelf.';
  if (is(/amazon/i)) return '';
  return `The website price can differ from the shelf at ${keyLabel(state.stores, key)}. Choose your own store on their site first.`;
}

export interface PriceInputs {
  price: HTMLInputElement;
  size: HTMLInputElement;
  unit: HTMLSelectElement;
  sale: HTMLInputElement;
  saleEnd: HTMLInputElement;
}

function fill(got: PagePrice, to: PriceInputs) {
  to.price.value = String(got.was ?? got.price);
  if (got.was) {
    if (to.sale.value !== String(got.price)) to.saleEnd.value = '';
    to.sale.value = String(got.price);
  }
  if (got.size && got.unit) {
    to.size.value = String(got.size);
    to.unit.value = got.unit;
  }
}

function said(got: PagePrice, item: Item, to: PriceInputs): string {
  const pack = got.size && got.unit ? ` for ${got.size} ${got.unit}` : '';
  return [
    got.title ? `Read "${got.title}": ` : `No line on that page names ${itemLabel(item)}, so make sure it is the right product. Read `,
    got.was ? `${money(got.price)}${pack}, marked down from ${money(got.was)}. Add the date the sale ends if the page gives one.` : `${money(got.price)}${pack}.`,
    !pack && (Number(to.size.value) > 0 ? ' No pack size found, so the one below is from before.' : ' No pack size found: add it.'),
    got.unsureSize && ' The size in the name does not fit the page\'s unit price.',
    ' Check the price and pack size, then save.',
  ].filter(Boolean).join('');
}

/** The box a copied product page is pasted into. It fills the price form; nothing is saved until the person does. */
export function pasteBox(item: Item, to: PriceInputs, open: boolean, filled: () => void) {
  const status = h('p', { class: 'hint', role: 'status' });
  const read = () => {
    if (!text.value.trim()) return void (status.textContent = '');
    const got = pagePrice(text.value, itemLabel(item));
    if (!got) return void (status.textContent = 'No price found in the pasted text. Some stores show it only once you are signed in.');
    fill(got, to);
    status.textContent = said(got, item, to);
    filled();
  };
  const text = h('textarea', { rows: 3, 'aria-label': 'Copied product page', placeholder: 'On the product page: select all, copy. Then paste here.', oninput: read });
  const box = h('details', { open }, h('summary', {}, 'Paste a product page'), text, status);
  return { box, focus: () => text.focus() };
}

/** Where a store's website search lives, for "Check at" links. Shared by every store on the price list. */
export function editSearch(key: string, back: () => void) {
  const state = view();
  const name = keyLabel(state.stores, key);
  const own = state.stores.find((s) => s.priceKey === key && s.searchUrl);
  const known = state.stores.filter((s) => s.priceKey === key).map(knownTemplate).find((t) => t);
  const address = h('input', { type: 'url', required: true, maxlength: MAX_TEMPLATE * 2, value: templateFor(state.stores, key) ?? '', autocomplete: 'off' });
  const status = h('p', { class: 'hint error', role: 'status' });
  const put = (searchUrl: string | undefined) => {
    dispatch({
      type: 'setStores',
      stores: view().stores.map(({ searchUrl: was, ...s }) => {
        const next = s.priceKey === key ? searchUrl : was;
        return next ? { ...s, searchUrl: next } : s;
      }),
    });
    back();
  };
  openDialog(`Website search: ${name}`,
    h('p', {}, `On ${name}'s website, search for the word ${SAMPLE_WORD}. Then copy the address of the results page and paste it here.`),
    h('form', {
      onsubmit: (e: Event) => {
        e.preventDefault();
        const template = learnTemplate(address.value);
        if (template) put(template);
        else status.textContent = `That address needs to start with https:// and have the word ${SAMPLE_WORD} (or {item}) after the site's name.`;
      },
    },
      field('Address', address),
      status,
      h('p', { class: 'hint' }, '{item} marks where the item name goes.'),
      h('div', { class: 'row' },
        h('button', { class: 'pri' }, 'Save'),
        !!own && button(known ? 'Use the usual address' : 'Remove', () => put(undefined)),
        button('Cancel', back)),
    ));
}
