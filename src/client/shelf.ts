import { findBarcode, sameBarcode, validBarcode, weighedLabel } from '../shared/barcode.ts';
import { age, toCheck, type ToCheck } from '../shared/fresh.ts';
import { itemLabel, words } from '../shared/matching.ts';
import { keyLabel, priceKeys, priceOn } from '../shared/pricing.ts';
import { sizeFromText } from '../shared/receipts.ts';
import { standing } from '../shared/shelf.ts';
import { UNITS, type Item, type Offer, type Unit } from '../shared/types.ts';
import { checkLinks, pasteBox, siteNote } from './checkstore.ts';
import { button, check, field, h, money, openDialog, perUnit, today, uid } from './dom.ts';
import { scan } from './scan.ts';
import { dispatch, view } from './store.ts';

// A price read off a shelf tag, saved in a few taps: say what it is (scan it,
// find it, or pick from what is worth checking here), then price and pack size.

const STORE_KEY = 'froogal-store';
const WHY: Record<ToCheck['why'], string> = { none: 'no price here', size: 'pack size missing', old: 'old price' };

/** The store being priced, kept for the next time. */
function startKey(keys: string[], wanted?: string) {
  const saved = localStorage.getItem(STORE_KEY);
  return wanted ?? keys.find((k) => k === saved) ?? keys[0]!;
}

const find = (items: Item[], text: string) => {
  const asked = words(text);
  if (!asked.length) return [];
  // Every word must start a word of the name, so "chick" finds chickpeas while typing.
  return items.filter((i) => {
    const name = words(`${itemLabel(i)} ${i.aliases}`);
    return asked.every((w) => name.some((n) => n.startsWith(w)));
  }).sort((a, b) => itemLabel(a).length - itemLabel(b).length).slice(0, 8);
};

export function shelfPrice(start: { itemId?: string; priceKey?: string } = {}) {
  const first = view();
  const keys = priceKeys(first.stores);
  if (!keys.length) return alert('Add your stores first, on the Stores tab.');

  let itemId = start.itemId;
  let barcode = '';
  let note = '';
  /** The store whose website was just opened from here, so its page is about to be pasted. */
  let onSite = '';
  let stopCamera = () => {};
  /** Goes up whenever the camera is no longer wanted, so one still starting is let go. */
  let turn = 0;
  const camOff = () => { turn++; stopCamera(); stopCamera = () => {}; };

  const store = h('select', { value: startKey(keys, start.priceKey), onchange: () => { localStorage.setItem(STORE_KEY, store.value); onSite = ''; draw(); } },
    ...keys.map((k) => h('option', { value: k }, keyLabel(first.stores, k))));
  const body = h('div', {});
  openDialog('Shelf price', field('Store', store), body);
  document.querySelector('dialog')!.addEventListener('close', camOff, { once: true });

  function draw() {
    camOff();
    const item = view().items.find((i) => i.id === itemId);
    body.replaceChildren(...(item ? priceForm(item) : chooser()).filter((n): n is Node => !!n));
  }

  function gotCode(code: string) {
    note = '';
    if (weighedLabel(code)) {
      note = 'That label is for one weighed package, not the product. Find the item by name and use its price per lb.';
      barcode = '';
    } else {
      barcode = code;
      const hit = findBarcode(view().items, code);
      if (hit) itemId = hit.item.id;
      else note = `Barcode ${code} is new. Find the item it belongs to, or add it, and it will be known next time.`;
    }
    draw();
  }

  function chooser(): (Node | false)[] {
    const state = view();
    const date = today();
    const video = h('video', { class: 'scan', hidden: true, playsinline: true, muted: true });
    video.muted = true;
    const say = h('p', { class: 'hint', role: 'status' }, note);
    const start = button('Scan barcode', () => {
      camOff();
      const mine = turn;
      start.disabled = true;
      say.textContent = 'Starting the camera…';
      scan(video, gotCode).then((stop) => {
        if (mine !== turn) return stop();
        stopCamera = stop;
        video.hidden = false;
        say.textContent = 'Hold the barcode flat in the picture.';
      }, (e: Error) => {
        start.disabled = false;
        say.textContent = e.message;
      });
    }, 'pri');

    const list = h('div', {});
    const name = h('input', { placeholder: 'Item name, or the digits under the barcode', autocomplete: 'off', 'aria-label': 'Item name or barcode', oninput: () => look() });
    const choose = (id: string) => { itemId = id; note = ''; draw(); };
    const add = (text: string) => {
      const id = uid();
      dispatch({ type: 'putItem', item: { id, brand: '', product: text.slice(0, 80), variant: '', aliases: '', perishable: false, genericOk: true } });
      choose(id);
    };
    const look = () => {
      const text = name.value.trim();
      const code = text.replace(/[\s-]/g, '');
      if (validBarcode(code)) return gotCode(code);
      const hits = find(state.items, text);
      list.replaceChildren(
        ...hits.map((i) => h('button', { type: 'button', class: 'offer', onclick: () => choose(i.id) }, h('b', {}, itemLabel(i)))),
        ...(/[A-Za-z]{2}/.test(text) ? [button(`Add "${text}" as a new item`, () => add(text))] : []),
      );
    };

    const worth = toCheck(state, store.value, date);
    return [
      h('div', { class: 'row' }, start),
      video,
      say,
      field('Or find it', name),
      list,
      worth.length > 0 && h('h3', {}, `Worth checking at ${keyLabel(state.stores, store.value)}`),
      worth.length > 0 && h('ul', { class: 'cards' }, ...worth.slice(0, 30).map((c) => h('li', {},
        h('button', { type: 'button', class: 'card', onclick: () => { barcode = ''; choose(c.item.id); } },
          h('b', {}, itemLabel(c.item), ' ', c.onList && h('span', { class: 'tag' }, 'on the list')),
          h('span', {}, c.why === 'none' ? WHY.none : `${WHY[c.why]}, seen ${age(c.seen!, date)}`))))),
      worth.length > 30 && h('p', { class: 'hint' }, `And ${worth.length - 30} more.`),
    ];
  }

  function priceForm(item: Item): (Node | false)[] {
    const state = view();
    const key = store.value;
    const date = today();
    const old = item.offers[key];
    const pack = barcode ? item.packs?.find((p) => sameBarcode(p.barcode, barcode)) : undefined;
    // A barcode seen for the first time may be another size, so nothing is assumed about it.
    const known = pack?.size && pack.unit ? pack : barcode && !pack && item.packs?.length ? undefined : old?.size && old.unit ? old : sizeFromText(itemLabel(item));
    const decimal = (value: unknown, more: Record<string, unknown> = {}) =>
      h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: 0, max: 100000, value: value ?? '', oninput: () => judge(), ...more });
    const saleOn = old?.sale && old.saleEnd && old.saleEnd >= date;
    const price = decimal('', { required: true, min: 0.01 });
    const size = decimal(known?.size);
    // A new pack is most likely measured the way the item's other stores measure it.
    const usual = known?.unit ?? Object.values(item.offers).find((o) => o.unit)?.unit ?? 'oz';
    const unit = h('select', { value: usual, onchange: () => judge() }, ...UNITS.map((u) => h('option', { value: u }, u)));
    const sale = decimal(saleOn ? old.sale : '');
    const saleEnd = h('input', { type: 'date', min: date, value: saleOn ? old.saleEnd : '' });
    const verdict = h('div', { class: 'verdict', role: 'status' });

    const web = h('input', { type: 'checkbox', checked: onSite === key });
    const webRow = h('div', { hidden: onSite !== key }, check('This is a website price', web), h('p', { class: 'hint' }, siteNote(state, key)));
    const paste = pasteBox(item, { price, size, unit, sale, saleEnd }, onSite === key, () => {
      web.checked = true;
      webRow.hidden = false;
      if (sale.value) saleBox.open = true;
      judge();
    });
    const went = () => {
      onSite = key;
      web.checked = true;
      webRow.hidden = false;
      paste.box.open = true;
      paste.focus();
    };
    const saleBox = h('details', { open: !!saleOn }, h('summary', {}, 'On sale'),
      h('div', { class: 'pair' }, field('Sale price', sale), field('Sale ends', saleEnd)));

    const offer = (): Offer => ({
      price: Number(price.value),
      ...(Number(size.value) > 0 ? { size: Number(size.value), unit: unit.value as Unit } : {}),
      ...(Number(sale.value) > 0 ? { sale: Number(sale.value), ...(saleEnd.value ? { saleEnd: saleEnd.value } : {}) } : {}),
      source: web.checked ? 'website' : 'shelf',
      seen: date,
    });
    const line = (o: Offer) => {
      const s = standing(item, key, o, keys, date);
      if (!s) return '';
      if (s.here.unitPrice === undefined) return 'Add the pack size, or this price cannot be compared with your other stores.';
      const mine = `${perUnit(s.here.unitPrice, s.here.baseUnit)} here`;
      if (!s.best) return s.apart ? `${mine}. Your other stores' prices are in a different kind of unit or have no pack size.` : `${mine}. No other store has a price yet.`;
      const there = `${keyLabel(state.stores, s.best.priceKey)} at ${perUnit(s.best.unitPrice, s.best.baseUnit)} (seen ${age(s.best.seen, date)})`;
      const pct = Math.round(s.gap * 100);
      return pct < 1 ? `${mine}, about the same as ${there}.` : s.cheapestHere ? `${mine}, ${pct}% less than ${there}.` : `${mine}. Cheaper: ${there}, ${pct}% less.`;
    };
    function judge() {
      verdict.textContent = Number(price.value) > 0 ? line(offer()) : '';
    }

    const was = old && priceOn(old, date);
    const save = () => {
      const o = offer();
      const said = line(o);
      dispatch({ type: 'setOffer', itemId: item.id, priceKey: key, offer: o });
      if (barcode) {
        dispatch({ type: 'addPack', itemId: item.id, pack: { barcode, ...(o.size && o.unit ? { size: o.size, unit: o.unit } : {}) } });
      }
      const status = view().list.status;
      note = `Saved ${itemLabel(item)}. ${said}${status === 'final' || status === 'shopping' ? ' Press Re-split unticked on the list to use it.' : ''}`;
      itemId = undefined;
      barcode = '';
      onSite = '';
      draw();
    };

    queueMicrotask(() => (onSite === key ? paste.focus() : price.focus()));
    return [
      h('h3', {}, itemLabel(item)),
      !!was && h('p', { class: 'hint' }, `Was ${money(was.price)}${old.size ? ` for ${old.size} ${old.unit}` : ''}, seen ${age(old.seen, date)}.`),
      checkLinks(state, item, [key], went, () => shelfPrice({ itemId: item.id, priceKey: key })),
      paste.box,
      h('form', { onsubmit: (e: Event) => { e.preventDefault(); save(); } },
        field('Price', price),
        h('div', { class: 'pair' }, field('Pack size', size), field('Unit', unit)),
        h('p', { class: 'hint' }, 'Sold by weight? Enter the price per lb, with a size of 1 lb.'),
        verdict,
        webRow,
        saleBox,
        h('div', { class: 'row' },
          h('button', { class: 'pri' }, 'Save price'),
          !!old?.price && button('Same as before', () => {
            price.value = String(old.price);
            if (!size.value && old.size) { size.value = String(old.size); unit.value = old.unit!; }
            judge();
          }),
          button('Another item', () => { itemId = undefined; barcode = ''; note = ''; onSite = ''; draw(); }))),
    ];
  }

  draw();
}
