import { itemLabel } from '../shared/matching.ts';
import { keyLabel, priceKeys } from '../shared/pricing.ts';
import { codeOffer, parseReceipt, sizeFromText, type ParsedReceipt } from '../shared/receipts.ts';
import { UNITS, type StoreCode, type Unit } from '../shared/types.ts';
import { button, check, closeDialog, field, h, money, openDialog, today, uid } from './dom.ts';
import { dispatch, view } from './store.ts';

// Bring in a receipt the person already has: text copied from the store's
// receipts page, or that page saved from the browser. Froogal never signs in
// to a store.

/** A saved web page as plain text, one block per line. Nothing in it runs. */
export function pageText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style, noscript, template, svg').forEach((el) => el.remove());
  doc.querySelectorAll('br, p, div, tr, li, h1, h2, h3, h4, h5, h6, section, article, table, header, footer').forEach((el) => el.append('\n'));
  doc.querySelectorAll('td, th, span').forEach((el) => el.append(' '));
  return doc.body?.textContent ?? '';
}

async function receiptId(priceKey: string, date: string, parsed: ParsedReceipt) {
  const bytes = new TextEncoder().encode(JSON.stringify([priceKey, date, parsed.lines]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

const codesOf = (priceKey: string) => (view().codes ?? []).filter((c) => c.priceKey === priceKey);

export function importReceipt(redraw: () => void) {
  const state = view();
  const keys = priceKeys(state.stores);
  if (!keys.length) return alert('Add your stores first, on the Stores tab.');
  const costco = keys.find((k) => /costco/i.test(keyLabel(state.stores, k)));
  const store = h('select', { value: costco ?? keys[0] }, ...keys.map((k) => h('option', { value: k }, keyLabel(state.stores, k))));
  const date = h('input', { type: 'date', max: today() });
  const text = h('textarea', { rows: 8, placeholder: 'Paste the receipt here' });
  const file = h('input', {
    type: 'file', accept: '.txt,.htm,.html,text/plain,text/html',
    onchange: () => {
      const f = file.files?.[0];
      if (!f) return;
      void f.text().then((t) => {
        text.value = /\.html?$/i.test(f.name) || /^\s*</.test(t) ? pageText(t) : t;
        read();
      });
    },
  });
  const preview = h('div', {});
  let parsed: ParsedReceipt | null = null;

  function read() {
    parsed = parseReceipt(text.value);
    if (parsed.date && !date.value) date.value = parsed.date;
    const codes = codesOf(store.value);
    const sum = parsed.lines.reduce((n, l) => n + l.amount - l.savings, 0);
    const parts: (Node | false)[] = [
      !parsed.lines.length
        ? h('p', { class: 'empty' }, 'No products found in that text.')
        : h('ul', { class: 'history' }, ...parsed.lines.map((l) => {
          const known = codes.find((c) => c.code === l.code);
          const item = known?.itemId && state.items.find((i) => i.id === known.itemId);
          return h('li', {},
            h('span', {}, `${l.text}${l.qty > 1 ? ` ×${l.qty}` : ''}`,
              ' ', h('span', { class: 'tag' }, known?.ignore ? 'skipped' : item ? itemLabel(item) : 'new')),
            h('span', {}, money(l.amount - l.savings), l.savings > 0 ? ` (saved ${money(l.savings)})` : ''),
          );
        })),
      parsed.lines.length > 0 && h('p', { class: 'hint' },
        `${parsed.lines.length} products, ${money(sum)} before tax`,
        parsed.total !== undefined ? `; the receipt's total is ${money(parsed.total)}.` : '.'),
      parsed.skipped.length > 0 && h('details', {},
        h('summary', {}, `${parsed.skipped.length} line${parsed.skipped.length > 1 ? 's' : ''} not understood`),
        h('ul', { class: 'history' }, ...parsed.skipped.map((s) => h('li', {}, s))),
      ),
    ];
    preview.replaceChildren(...parts.filter((p): p is Node => !!p));
  }

  async function save() {
    if (!parsed) read();
    if (!parsed!.lines.length) return;
    if (!date.value) return alert('Enter the date on the receipt.');
    if (date.value > today()) return alert('That date is in the future.');
    const id = await receiptId(store.value, date.value, parsed!);
    dispatch({ type: 'addReceipt', receiptId: id, priceKey: store.value, date: date.value, lines: parsed!.lines });
    closeDialog();
    const waiting = codesOf(store.value).filter((c) => !c.itemId && !c.ignore).length;
    redraw();
    if (waiting) linkCodes(store.value, redraw);
  }

  openDialog('Import a receipt',
    h('p', { class: 'hint' },
      'Open the receipt in your store account (Costco: Orders & Purchases, then Warehouse), select its text and copy it here, ',
      'or save the page from your browser and choose the file. Froogal never signs in to your store.'),
    h('div', { class: 'pair' }, field('Store', store), field('Receipt date', date)),
    text,
    field('Or a saved page', file),
    h('div', { class: 'row' }, button('Read receipt', read), button('Save receipt', () => void save(), 'pri')),
    preview,
  );
}

/** Products from receipts that are not tied to an item yet, and those that are. */
export function linkCodes(priceKey: string | undefined, redraw: () => void) {
  const state = view();
  const codes = (state.codes ?? []).filter((c) => !priceKey || c.priceKey === priceKey);
  const open = codes.filter((c) => !c.itemId && !c.ignore).sort((a, b) => b.receipts - a.receipts || a.text.localeCompare(b.text));
  const done = codes.filter((c) => c.itemId || c.ignore).sort((a, b) => a.text.localeCompare(b.text));
  const rowOf = (c: StoreCode) => {
    const item = c.itemId && state.items.find((i) => i.id === c.itemId);
    return h('li', {}, h('button', { type: 'button', class: 'card', onclick: () => linkOne(c, redraw) },
      h('b', {}, c.text),
      h('span', {}, [
        keyLabel(state.stores, c.priceKey),
        /^\d+$/.test(c.code) ? `#${c.code}` : '',
        `${money(c.last.sale ?? c.last.price)} on ${c.last.date}`,
        c.receipts > 1 ? `on ${c.receipts} receipts` : '',
        c.ignore ? 'skipped' : item ? `${itemLabel(item)}${c.size ? `, ${c.size} ${c.unit}` : ''}` : '',
      ].filter(Boolean).join(' · ')),
    ));
  };
  openDialog('Receipt products',
    h('p', { class: 'hint' }, 'Tie each product to an item and its pack size once. Every later receipt then prices that item by itself.'),
    open.length ? h('ul', { class: 'cards' }, ...open.map(rowOf)) : h('p', { class: 'empty' }, 'Nothing waiting.'),
    done.length > 0 && h('details', {}, h('summary', {}, `${done.length} already linked or skipped`), h('ul', { class: 'cards' }, ...done.map(rowOf))),
  );
}

function linkOne(code: StoreCode, redraw: () => void) {
  const state = view();
  const back = () => { redraw(); linkCodes(code.priceKey, redraw); };
  const guess = sizeFromText(code.text);
  const items = [...state.items].sort((a, b) => itemLabel(a).localeCompare(itemLabel(b)));
  const NEW = '__new';
  const pick = h('select', { value: code.itemId ?? '' },
    h('option', { value: '' }, 'Choose an item…'),
    h('option', { value: NEW }, 'New item named from the receipt'),
    ...items.map((i) => h('option', { value: i.id }, itemLabel(i))),
  );
  const size = h('input', { type: 'number', step: 'any', min: 0, max: 100000, inputmode: 'decimal', required: true, value: code.size ?? guess?.size ?? '' });
  const unit = h('select', { value: code.unit ?? guess?.unit ?? 'oz' }, ...UNITS.map((u) => h('option', { value: u }, u)));
  const perishable = h('input', { type: 'checkbox' });
  const preview = codeOffer({ ...code, itemId: 'x', size: 1, unit: 'ct' });

  openDialog(code.text,
    h('p', { class: 'hint' }, `${keyLabel(state.stores, code.priceKey)} · ${money(code.last.price)} a pack`,
      preview?.sale !== undefined ? `, ${money(preview.sale)} with savings` : '', ` on ${code.last.date}`),
    h('form', {
      onsubmit: (e: Event) => {
        e.preventDefault();
        if (!pick.value || !(Number(size.value) > 0)) return;
        let itemId = pick.value;
        if (itemId === NEW) {
          itemId = uid();
          dispatch({
            type: 'putItem',
            item: { id: itemId, brand: '', product: code.text.slice(0, 80), variant: '', aliases: '', perishable: perishable.checked, genericOk: true },
          });
        }
        dispatch({ type: 'linkCode', priceKey: code.priceKey, code: code.code, link: { itemId, size: Number(size.value), unit: unit.value as Unit } });
        back();
      },
    },
      field('Item', pick),
      check('Perishable (for a new item)', perishable),
      h('div', { class: 'pair' }, field('Pack size', size), field('Unit', unit)),
      h('p', { class: 'hint' }, 'For meat and other packs priced by weight, use a typical pack size.'),
      h('div', { class: 'row' },
        h('button', { class: 'pri' }, 'Link'),
        !code.ignore && button('Not something we compare', () => {
          dispatch({ type: 'linkCode', priceKey: code.priceKey, code: code.code, link: { ignore: true } });
          back();
        }),
        (code.itemId || code.ignore) && button('Unlink', () => {
          dispatch({ type: 'linkCode', priceKey: code.priceKey, code: code.code, link: null });
          back();
        }),
      ),
    ),
  );
}
