import { age, isStale, lastPaid } from '../shared/fresh.ts';
import { itemLabel, matchItems } from '../shared/matching.ts';
import { keyLabel, priceKeys, priceOn } from '../shared/pricing.ts';
import { SOURCES, UNITS, type Item, type Line, type Offer, type State } from '../shared/types.ts';
import { checkLinks, pasteBox, siteNote } from './checkstore.ts';
import { button, check, closeDialog, field, h, openDialog, perUnit, today, uid, money } from './dom.ts';
import { api, dispatch, isRunner, sync, view } from './store.ts';

const SOURCE_NAMES: Record<string, string> = {
  shelf: 'Shelf tag', receipt: 'Receipt', website: 'Website', circular: 'Weekly circular', coupon: 'Coupon book',
  lookup: 'Price database', other: 'Other',
};

function form(onsubmit: () => void, ...children: Parameters<typeof h>[2][]) {
  return h('form', { onsubmit: (e: Event) => { e.preventDefault(); onsubmit(); } }, ...children);
}

const input = (value: unknown, props: Record<string, unknown> = {}) => h('input', { value: value ?? '', ...props });
const decimal = (value: unknown) => input(value, { inputmode: 'decimal', type: 'number', step: 'any', min: 0, max: 100000 });
const number = (el: HTMLInputElement) => (el.value === '' ? undefined : Number(el.value));

/** Past prices, filled in once the server answers. */
function history(itemId: string, priceKey: string) {
  const box = h('div', {});
  // Send anything still queued first, so a price just saved is listed.
  void sync()
    .then(() => api<{ prices: { offer: Offer; by: string }[] }>('/api/history', { itemId, priceKey }))
    .then(({ prices }) => {
      if (!prices.length) return;
      box.replaceChildren(
        h('h3', {}, 'Price history'),
        h('ul', { class: 'history' }, ...prices.map(({ offer, by }) => h('li', {},
          h('span', {}, [offer.seen, SOURCE_NAMES[offer.source], by].filter(Boolean).join(' · ')),
          h('span', {}, [
            offer.price ? money(offer.price) : '',
            offer.sale ? `sale ${money(offer.sale)}${offer.saleEnd ? ` to ${offer.saleEnd}` : ''}` : '',
            offer.size ? `${offer.size} ${offer.unit}` : '',
          ].filter(Boolean).join(' · ')),
        ))),
      );
    })
    .catch(() => box.replaceChildren(h('p', { class: 'hint' }, 'Price history needs a connection.')));
  return box;
}

export function editOffer(itemId: string, key: string, after: () => void = closeDialog, onSite = false) {
  const state = view();
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return closeDialog();
  const old: Partial<Offer> = item.offers[key] ?? {};

  const price = decimal(old.price);
  const size = decimal(old.size);
  const unit = h('select', { value: old.unit ?? 'oz' }, ...UNITS.map((u) => h('option', { value: u }, u)));
  const sale = decimal(old.sale);
  const saleEnd = input(old.saleEnd, { type: 'date' });
  const clipRequired = input('', { type: 'checkbox', checked: old.clipRequired });
  const clipped = input('', { type: 'checkbox', checked: old.clipped });
  const source = h('select', { value: onSite ? 'website' : 'shelf' }, ...SOURCES.map((s) => h('option', { value: s }, SOURCE_NAMES[s]!)));
  const paste = pasteBox(item, { price, size, unit, sale, saleEnd }, onSite, () => { source.value = 'website'; });

  openDialog(
    `${keyLabel(state.stores, key)}: ${itemLabel(item)}`,
    old.seen ? h('p', { class: 'hint' }, `Last seen ${old.seen} (${SOURCE_NAMES[old.source ?? 'other']})`) : null,
    checkLinks(state, item, [key], () => { source.value = 'website'; paste.box.open = true; paste.focus(); }, () => editOffer(itemId, key, after)),
    h('p', { class: 'hint' }, siteNote(state, key)),
    paste.box,
    form(
      () => {
        const offer: Offer = { source: source.value as Offer['source'], seen: today() };
        Object.assign(offer, clean({ price: number(price), size: number(size), sale: number(sale), saleEnd: saleEnd.value || undefined }));
        if (offer.size) offer.unit = unit.value as Offer['unit'];
        if (clipRequired.checked) Object.assign(offer, { clipRequired: true, clipped: clipped.checked });
        dispatch({ type: 'setOffer', itemId, priceKey: key, offer });
        after();
      },
      field('Price', price),
      h('div', { class: 'pair' }, field('Pack size', size), field('Unit', unit)),
      h('div', { class: 'pair' }, field('Sale price', sale), field('Sale ends', saleEnd)),
      check('Sale needs a digital coupon', clipRequired),
      check('Coupon is clipped', clipped),
      field('Where you saw it', source),
      h('div', { class: 'row' },
        h('button', { class: 'pri' }, 'Save price'),
        item.offers[key] && button('Remove price', () => { dispatch({ type: 'setOffer', itemId, priceKey: key, offer: null }); after(); }),
      ),
    ),
    history(itemId, key),
  );
  if (onSite) paste.focus();
}

const clean = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

function offerRows(state: State, item: Item, after: () => void) {
  const keys = priceKeys(state.stores);
  const rows: HTMLElement[] = keys.map((key) => {
    const offer = item.offers[key];
    const p = offer && priceOn(offer, today());
    return h('button', { type: 'button', class: 'offer', onclick: () => editOffer(item.id, key, after) },
      h('b', {}, keyLabel(state.stores, key)),
      h('span', {}, p ? `${money(p.price)}${p.onSale ? ' sale' : ''} · ${perUnit(p.unitPrice, p.baseUnit)}, ${age(offer.seen, today())}` : 'Add price',
        p && isStale(item, offer, today()) && ' ', p && isStale(item, offer, today()) && h('span', { class: 'tag warn' }, 'recheck')),
    );
  });
  // Opens the store's site, and that store's price here, ready for the copied page.
  if (keys.length) rows.push(checkLinks(state, item, keys, (key) => editOffer(item.id, key, after, true), () => editItem(item.id)));
  return rows;
}

export function editItem(id: string | undefined, preset: Partial<Item> = {}, created?: (id: string) => void) {
  const state = view();
  const existing = state.items.find((i) => i.id === id);
  const item = existing ?? { id: uid(), brand: '', product: '', variant: '', aliases: '', perishable: false, genericOk: true, offers: {}, ...preset };

  const paid = lastPaid(state.codes, item.id);

  const brand = input(item.brand, { maxlength: 80, placeholder: 'e.g. Kirkland' });
  const product = input(item.product, { maxlength: 80, required: true, placeholder: 'e.g. chickpeas' });
  const variant = input(item.variant, { maxlength: 80, placeholder: 'e.g. Organic' });
  const aliases = input(item.aliases, { maxlength: 300, placeholder: 'comma separated' });
  const perishable = input('', { type: 'checkbox', checked: item.perishable });
  const genericOk = input('', { type: 'checkbox', checked: item.genericOk });
  const barcode = input(item.barcode ?? '', {
    inputmode: 'numeric', pattern: '[0-9]{8,14}', maxlength: 14, placeholder: 'digits under the stripes, for price lookup',
    title: '8 to 14 digits',
  });

  openDialog(
    existing ? itemLabel(item) : 'New item',
    form(
      () => {
        dispatch({
          type: 'putItem',
          item: {
            id: item.id, brand: brand.value.trim(), product: product.value.trim(), variant: variant.value.trim(),
            aliases: aliases.value.trim(), perishable: perishable.checked, genericOk: genericOk.checked,
            ...(barcode.value.trim() ? { barcode: barcode.value.trim() } : {}),
          },
        });
        created?.(item.id);
        // A new item goes straight on to its prices.
        if (existing || !isRunner()) closeDialog();
        else editItem(item.id);
      },
      field('Brand', brand),
      field('Product', product),
      field('Variant', variant),
      field('Nicknames', aliases),
      field('Barcode', barcode),
      check('Perishable', perishable),
      check('OK to pick when the list names no brand', genericOk),
      h('div', { class: 'row' },
        h('button', { class: 'pri' }, existing ? 'Save item' : 'Add item'),
        existing && isRunner() && button('Delete item', () => {
          if (confirm(`Delete ${itemLabel(item)} and its prices?`)) {
            dispatch({ type: 'deleteItem', itemId: item.id });
            closeDialog();
          }
        }),
      ),
    ),
    // Prices are the runner's to keep.
    existing && isRunner() && h('h3', {}, 'Prices'),
    existing && isRunner() && paid && h('p', { class: 'hint' },
      `Last paid ${money(paid.last.sale ?? paid.last.price)}${paid.last.per ? ` per ${paid.last.per}` : ''} at ${keyLabel(state.stores, paid.priceKey)} on ${paid.last.date}.`),
    existing && isRunner() && !state.stores.length && h('p', { class: 'hint' }, 'Add your stores first, on the Stores tab.'),
    ...(existing && isRunner() ? offerRows(state, item, () => editItem(item.id)) : []),
  );
}

export function editLine(line: Line) {
  const state = view();
  const listId = state.list.id;
  const waiting = !!state.next?.some((l) => l.id === line.id);
  const move = (to: 'this' | 'next') => {
    dispatch({ type: 'moveLine', listId, lineId: line.id, to, date: today() });
    closeDialog();
  };
  const text = input(line.text, { maxlength: 120, required: true });
  const qty = input(line.qty, { type: 'number', min: 1, max: 99, inputmode: 'numeric' });
  const match = matchItems(line.text, state.items);
  const planned = line.plan?.itemId;
  const itemId = line.itemId ?? planned ?? (match.kind === 'match' ? match.items[0]!.id : undefined);
  const item = state.items.find((i) => i.id === itemId);

  const suggested = match.kind === 'ambiguous' ? match.items : [];
  const rest = state.items.filter((i) => !suggested.includes(i)).sort((a, b) => itemLabel(a).localeCompare(itemLabel(b)));
  const pick = h('select', {
    value: line.itemId ?? '',
    onchange: () => {
      if (!pick.value) return;
      dispatch({ type: 'pickItem', listId, lineId: line.id, itemId: pick.value, date: today() });
      closeDialog();
    },
  },
    h('option', { value: '' }, 'Choose an item…'),
    ...[...suggested, ...rest].map((i) => h('option', { value: i.id }, itemLabel(i))),
  );

  openDialog(
    line.text,
    h('p', { class: 'hint' }, `Added by ${line.addedBy}${line.done ? `, ticked by ${line.done.by}` : ''}`),
    !line.done && form(
      () => {
        dispatch({ type: 'editLine', listId, lineId: line.id, text: text.value.trim(), qty: Math.round(Number(qty.value)) || 1, date: today() });
        closeDialog();
      },
      h('div', { class: 'pair wide' }, field('Item', text), field('Packs', qty)),
      h('div', { class: 'row' },
        h('button', { class: 'pri' }, 'Save'),
        !waiting && button('Move to next week', () => move('next')),
        waiting && state.list.status !== 'done' && button('Move to this week', () => move('this')),
        button('Remove from list', () => { dispatch({ type: 'removeLine', listId, lineId: line.id }); closeDialog(); }),
      ),
    ),
    !line.done && state.items.length > 0 && field('Match to the price book', pick),
    !item && button('Add to the price book', () =>
      editItem(undefined, { product: line.text }, (id) =>
        dispatch({ type: 'pickItem', listId, lineId: line.id, itemId: id, date: today() }))),
    item && isRunner() && h('h3', {}, `Prices for ${itemLabel(item)}`),
    ...(item && isRunner() ? offerRows(state, item, () => closeDialog()) : []),
  );
}
