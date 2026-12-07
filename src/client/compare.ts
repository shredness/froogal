import { compare, type Comparison, type StorePrice } from '../shared/compare.ts';
import { keyLabel } from '../shared/pricing.ts';
import { staples, type Purchase } from '../shared/staples.ts';
import type { Unit } from '../shared/types.ts';
import { button, h, money, openDialog, perUnit, today } from './dom.ts';
import { createItem } from './receipts.ts';
import { api, dispatch, view } from './store.ts';

// Every product the receipts name, priced per unit at each store Froogal has a
// price for. Nothing changes unless a person confirms a match.

type Filter = 'cheaper' | 'staples' | 'all';

export function compareDialog(redraw: () => void, filter: Filter = 'cheaper') {
  const body = h('div', {}, h('p', { class: 'hint' }, 'Reading your receipts…'));
  openDialog('Compare what you buy', body);
  api<{ purchases: Purchase[] }>('/api/purchases', {})
    .catch(() => ({ purchases: [] as Purchase[] }))
    .then(({ purchases }) => show(body, purchases, filter, redraw));
}

function show(body: HTMLElement, purchases: Purchase[], filter: Filter, redraw: () => void) {
  const state = view();
  const date = today();
  const st = staples(purchases, state.codes ?? [], state.items, date);
  const rows = compare(state.codes ?? [], state.items, date, st.filter((s) => !s.stopped));
  const shown = rows.filter((r) => (filter === 'cheaper' ? r.saving > 0.02 : filter === 'staples' ? !!r.staple : true));
  const label = (k: string) => keyLabel(state.stores, k) || k;
  const again = () => { redraw(); show(body, purchases, filter, redraw); };
  const tab = (f: Filter, text: string) => button(text, () => show(body, purchases, f, redraw), f === filter ? 'pri' : '');

  const priceLine = (p: StorePrice, unit: string | undefined) =>
    `${label(p.priceKey)}: ${p.unitPrice !== undefined ? perUnit(p.unitPrice, unit) : 'size not set'} (${money(p.price)}${p.size ? ` for ${p.size} ${p.unit}` : ''}, ${p.seen})`;

  /** Pair this row's receipt product with a likely match, so both count as one item from now on. */
  const same = (r: Comparison, m: StorePrice) => {
    const codes = view().codes ?? [];
    const mine = codes.find((c) => c.priceKey === r.codes[0]!.priceKey && c.code === r.codes[0]!.code);
    if (!mine) return;
    if (m.itemId) {
      dispatch({ type: 'linkCode', priceKey: mine.priceKey, code: mine.code, link: { itemId: m.itemId, ...sizeOf(r.prices[0]) } });
    } else if (m.code) {
      const itemId = createItem(mine);
      dispatch({ type: 'linkCode', priceKey: m.priceKey, code: m.code, link: { itemId, ...sizeOf(m) } });
    }
    again();
  };

  body.replaceChildren(
    h('p', { class: 'hint' }, 'Everything your receipts name, priced per ounce (or fl oz, or each) at every store Froogal has a price for. ',
      'Products paired with the same item compare exactly; "maybe" prices are other stores\' products with a similar name, until you confirm one.'),
    h('div', { class: 'row' }, tab('cheaper', 'Cheaper elsewhere'), tab('staples', 'Staples'), tab('all', `All (${rows.length})`)),
    !rows.length ? h('p', { class: 'empty' }, 'No receipts yet. Import some on the Prices tab.')
      : !shown.length ? h('p', { class: 'empty' }, filter === 'cheaper' ? 'Nothing found cheaper at another store yet.' : 'Nothing here yet.')
      : h('ul', { class: 'cards' }, ...shown.slice(0, 300).map((r) => {
        const unit = r.baseUnit;
        return h('li', { class: 'card' },
          h('b', {}, r.text, ' ',
            r.saving > 0.02 && h('span', { class: 'tag' }, `${Math.round(r.saving * 100)}% less elsewhere`),
            r.staple && h('span', { class: 'tag' }, `bought ${r.staple.times}×, every ${r.staple.every} days`)),
          ...r.prices.map((p) => h('span', {}, priceLine(p, unit))),
          ...r.likely.map((m) => h('div', { class: 'row' },
            h('span', { class: 'hint' }, `maybe ${m.text}: ${priceLine(m, unit)}`),
            button('Same product', () => same(r, m)))),
        );
      })),
    shown.length > 300 ? h('p', { class: 'hint' }, `Showing 300 of ${shown.length}.`) : '',
  );
}

const sizeOf = (p: StorePrice | undefined) => (p?.size && p.unit ? { size: p.size, unit: p.unit as Unit } : {});
