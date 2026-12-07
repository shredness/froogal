import { itemLabel, words } from '../shared/matching.ts';
import { keyLabel, priceKeys, priceOn } from '../shared/pricing.ts';
import { amazonOrders, isAmazonOrders } from '../shared/amazon.ts';
import { itemFromText, parseReceipts, sizeFromText, type ParsedReceipt } from '../shared/receipts.ts';
import { UNITS, type Line, type StoreCode, type Unit } from '../shared/types.ts';
import { button, check, field, h, money, openDialog, today, uid } from './dom.ts';
import { pdfText } from './pdf.ts';
import { zipText } from './zip.ts';
import { dispatch, view } from './store.ts';

// Bring in receipts the person already has: PDFs or a saved page from their
// store account, or text copied from it. Froogal never signs in to a store,
// and files are read on this device.

/** A saved web page as plain text, one block per line. Nothing in it runs. */
export function pageText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style, noscript, template, svg').forEach((el) => el.remove());
  doc.querySelectorAll('br, p, div, tr, li, h1, h2, h3, h4, h5, h6, section, article, table, header, footer').forEach((el) => el.append('\n'));
  doc.querySelectorAll('td, th, span').forEach((el) => el.append(' '));
  return doc.body?.textContent ?? '';
}

// Amazon's data request ZIP keeps order history in "Your Amazon Orders/Order History.csv"
// (older ZIPs: Retail.OrderHistory.1.csv).
const AMAZON_ORDERS = /(^|\/)(Retail\.OrderHistory[^/]*|Order History[^/]*)\.csv$/i;

async function fileText(f: File): Promise<string> {
  if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') return pdfText(f);
  if (/\.zip$/i.test(f.name)) {
    const csv = await zipText(f, AMAZON_ORDERS);
    if (csv === undefined) throw new Error('No order history in this ZIP');
    return csv;
  }
  const t = await f.text();
  return /\.html?$/i.test(f.name) || /^\s*</.test(t) ? pageText(t) : t;
}

async function receiptId(priceKey: string, date: string, parsed: ParsedReceipt) {
  const bytes = new TextEncoder().encode(JSON.stringify([priceKey, date, parsed.lines]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

interface Found {
  from: string;
  parsed: ParsedReceipt;
  date: HTMLInputElement;
}

export function importReceipt(redraw: () => void) {
  const state = view();
  const keys = priceKeys(state.stores);
  if (!keys.length) return alert('Add your stores first, on the Stores tab.');
  const costco = keys.find((k) => /costco/i.test(keyLabel(state.stores, k)));
  const amazon = keys.find((k) => /amazon|whole foods/i.test(keyLabel(state.stores, k)));
  const yearAgo = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const since = h('input', { type: 'date', max: today(), value: yearAgo, onchange: () => rebuild() });
  const sizedOnly = h('input', { type: 'checkbox', checked: true, onchange: () => rebuild() });
  const groceryOnly = h('input', { type: 'checkbox', checked: true, onchange: () => rebuild() });
  const amazonBox = h('div', { hidden: true },
    h('p', { class: 'hint' }, 'Amazon order history lists everything you bought there, not only groceries.'),
    h('div', { class: 'pair' }, field('Orders from', since), check('Only groceries', groceryOnly), check('Only items with a pack size', sizedOnly)));
  // Amazon order files, kept so the filters above can be changed after reading.
  let amazonFiles: { name: string; text: string }[] = [];
  let others: Found[] = [];
  let amazonNote = '';
  const store = h('select', { value: costco ?? keys[0], onchange: () => show() },
    ...keys.map((k) => h('option', { value: k }, keyLabel(state.stores, k))));
  const text = h('textarea', { rows: 5, placeholder: 'Or paste receipt text here' });
  const status = h('p', { class: 'hint', role: 'status' });
  const preview = h('div', {});
  let found: Found[] = [];

  const found1 = (from: string, parsed: ParsedReceipt): Found =>
    ({ from, parsed, date: h('input', { type: 'date', max: today(), value: parsed.date ?? '', 'aria-label': `Date of ${from}`, onchange: () => show() }) });

  const file = h('input', {
    type: 'file', multiple: true, accept: '.pdf,.txt,.htm,.html,.csv,.zip,application/pdf,text/plain,text/html,text/csv,application/zip',
    onchange: () => void readFiles([...(file.files ?? [])]),
  });

  async function readFiles(files: File[]) {
    if (!files.length) return;
    others = [];
    amazonFiles = [];
    const failed: string[] = [];
    for (const [n, f] of files.entries()) {
      status.textContent = `Reading ${n + 1} of ${files.length}…`;
      try {
        const t = await fileText(f);
        if (isAmazonOrders(t)) {
          amazonFiles.push({ name: f.name, text: t });
          continue;
        }
        const receipts = parseReceipts(t);
        others.push(...receipts.map((parsed, i) => found1(receipts.length > 1 ? `${f.name}, receipt ${i + 1}` : f.name, parsed)));
      } catch {
        failed.push(f.name);
      }
    }
    status.textContent = failed.length ? `Could not read ${failed.join(', ')}.` : '';
    if (amazonFiles.length && amazon) store.value = amazon;
    rebuild();
  }

  function rebuild() {
    amazonBox.hidden = !amazonFiles.length;
    amazonNote = '';
    const fromAmazon = amazonFiles.flatMap((a) => {
      const got = amazonOrders(a.text, { since: since.value || undefined, sizedOnly: sizedOnly.checked, groceryOnly: groceryOnly.checked });
      const left = [
        got.notGrocery && `${plural(got.notGrocery, 'line')} outside Grocery`,
        got.unsized && `${plural(got.unsized, 'line')} without a pack size`,
        got.notDelivered && `${plural(got.notDelivered, 'line')} cancelled or not delivered`,
        got.otherCurrency && `${plural(got.otherCurrency, 'line')} in another currency`,
      ].filter(Boolean);
      if (left.length) amazonNote += `Left out: ${left.join(', ')}. `;
      return got.receipts.map((parsed) => found1(`Amazon order ${parsed.date ?? ''}`.trim(), parsed));
    });
    if (amazonFiles.length && !amazon) amazonNote += 'Add a store named Amazon (or Whole Foods) on the Stores tab, then choose it above. ';
    found = [...others, ...fromAmazon];
    show();
  }

  function readPasted() {
    amazonFiles = [];
    amazonBox.hidden = true;
    amazonNote = '';
    const receipts = parseReceipts(text.value);
    found = receipts.map((parsed, i) => found1(receipts.length > 1 ? `Pasted receipt ${i + 1}` : 'Pasted receipt', parsed));
    status.textContent = '';
    show();
  }

  function show() {
    const codes = (view().codes ?? []).filter((c) => c.priceKey === store.value);
    const products = found.reduce((n, r) => n + r.parsed.lines.length, 0);
    preview.replaceChildren(
      h('p', {}, found.length ? `${plural(found.length, 'receipt')}, ${plural(products, 'product')}.` : 'No receipts found.'),
      amazonNote && h('p', { class: 'hint' }, amazonNote),
      ...found.map((r) => {
        const sum = r.parsed.lines.reduce((n, l) => n + l.amount - l.savings, 0);
        const parts: (Node | string | false)[] = [
          h('summary', {}, `${r.from} · ${r.date.value || 'no date'} · ${plural(r.parsed.lines.length, 'product')} · ${money(sum)}`,
            !r.date.value && ' ', !r.date.value && h('span', { class: 'tag warn' }, 'needs a date')),
          field('Receipt date', r.date),
          r.parsed.total !== undefined && h('p', { class: 'hint' }, `The receipt's total is ${money(r.parsed.total)}, tax included.`),
          h('ul', { class: 'history' }, ...r.parsed.lines.map((l) => {
            const known = codes.find((c) => c.code === l.code);
            const item = known?.itemId && view().items.find((i) => i.id === known.itemId);
            return h('li', {},
              h('span', {}, `${l.text}${l.qty > 1 ? ` ×${l.qty}` : ''}`, ' ',
                h('span', { class: 'tag' }, known?.ignore ? 'skipped' : item ? itemLabel(item) : known ? 'not paired' : 'new')),
              h('span', {}, money(l.amount - l.savings), l.savings > 0 ? ` (saved ${money(l.savings)})` : ''),
            );
          })),
          r.parsed.skipped.length > 0 && h('details', {},
            h('summary', {}, `${r.parsed.skipped.length} line${r.parsed.skipped.length > 1 ? 's' : ''} not understood`),
            h('ul', { class: 'history' }, ...r.parsed.skipped.map((s) => h('li', {}, s))),
          ),
        ];
        return h('details', { open: found.length === 1 || (!r.date.value && found.length < 20) }, ...parts.filter((p): p is Node => !!p));
      }),
    );
  }

  async function save() {
    if (!found.length && text.value.trim()) readPasted();
    const ready = found.filter((r) => r.parsed.lines.length && r.date.value && r.date.value <= today());
    const left = found.length - ready.length;
    if (!ready.length) return alert(found.length ? 'Each receipt needs its date.' : 'Choose receipt files or paste a receipt first.');
    if (left && !confirm(`${left} receipt${left > 1 ? 's have' : ' has'} no date or no products and will be left out. Save the rest?`)) return;
    for (const r of ready) {
      const id = await receiptId(store.value, r.date.value, r.parsed);
      dispatch({ type: 'addReceipt', receiptId: id, priceKey: store.value, date: r.date.value, lines: r.parsed.lines });
    }
    redraw();
    receiptItems(store.value, redraw);
  }

  openDialog('Import receipts',
    h('p', { class: 'hint' },
      'Choose receipt PDFs from your store account (Costco: Orders & Purchases, then Warehouse), as many as you like, ',
      'or a saved page, or paste the text. For Amazon, choose the ZIP (or the Order History CSV in it) that Amazon emails after ',
      'Account, Manage your data, Request your data, Your Orders. Files are read on this device. Froogal never signs in to your store.'),
    field('Store', store),
    field('Receipt files', file),
    amazonBox,
    text,
    h('div', { class: 'row' }, button('Read pasted text', readPasted), button('Save receipts', () => void save(), 'pri')),
    status,
    preview,
  );
}

// ---- items from receipts ----

const perPack = (c: StoreCode) => c.last.sale ?? c.last.price;

/** Shopping-list lines most like a receipt product, best first. */
function likelyLines(code: StoreCode, lines: Line[]): Line[] {
  const mine = new Set(words(code.text));
  const score = (l: Line) => words(l.text).filter((w) => mine.has(w)).length;
  return lines.filter((l) => !l.done && score(l) > 0).sort((a, b) => score(b) - score(a));
}

/** Make a price-book item from a receipt product and pair them, with the pack size the description prints. */
export function createItem(code: StoreCode, perishable = false) {
  const id = uid();
  dispatch({ type: 'putItem', item: { id, ...itemFromText(code.text), variant: '', aliases: '', perishable, genericOk: true } });
  const size = code.size && code.unit ? { size: code.size, unit: code.unit } : sizeFromText(code.text);
  dispatch({ type: 'linkCode', priceKey: code.priceKey, code: code.code, link: { itemId: id, ...size } });
  return id;
}

/** Every product the receipts named, with its price. Pairing or creating an item is optional and can wait. */
export function receiptItems(priceKey: string | undefined, redraw: () => void) {
  const state = view();
  const again = () => { redraw(); receiptItems(priceKey, redraw); };
  const codes = (state.codes ?? []).filter((c) => !priceKey || c.priceKey === priceKey)
    .sort((a, b) => Number(!!a.ignore) - Number(!!b.ignore) || b.last.date.localeCompare(a.last.date) || a.text.localeCompare(b.text));
  const waiting = codes.filter((c) => !c.itemId && !c.ignore);
  openDialog('Items from receipts',
    h('p', { class: 'hint' },
      waiting.length ? `${plural(waiting.length, 'item')} not in the price book yet. ` : '',
      'Create an item from a receipt line, or pair it with your shopping list or price book, whenever you like. Its receipt price then counts in the split.'),
    waiting.length > 1 && h('div', { class: 'row' }, button(`Create items for all ${waiting.length}`, () => {
      if (!confirm(`Add ${plural(waiting.length, 'item')} to the price book, named from the receipts? Pack sizes printed on the receipt are filled in; add the rest when you like.`)) return;
      for (const c of waiting) createItem(c);
      again();
    })),
    !codes.length ? h('p', { class: 'empty' }, 'No receipts yet.') : h('ul', { class: 'cards' }, ...codes.map((c) => {
      const item = c.itemId ? state.items.find((i) => i.id === c.itemId) : undefined;
      const offer = item?.offers[c.priceKey];
      const p = offer && priceOn(offer, today());
      const unpaired = !item && !c.ignore;
      return h('li', { class: 'card' },
        h('b', {}, c.text, ' ', h('span', { class: unpaired ? 'tag warn' : 'tag' }, c.ignore ? 'skipped' : item ? itemLabel(item) : 'not in price book')),
        h('span', {}, [
          `${money(perPack(c))} a pack`,
          c.last.sale !== undefined ? `${money(c.last.price)} before savings` : '',
          c.last.date,
          keyLabel(state.stores, c.priceKey),
          c.receipts > 1 ? `on ${c.receipts} receipts` : '',
          p ? (p.unitPrice !== undefined ? `${money(p.unitPrice)}/${p.baseUnit}` : 'pack size not set') : '',
        ].filter(Boolean).join(' · ')),
        h('div', { class: 'row' },
          unpaired && button('Create item', () => { createItem(c); again(); }, 'pri'),
          button(unpaired ? 'Pair with…' : 'Change', () => pair(c, redraw)),
        ),
      );
    })),
  );
}

function pair(code: StoreCode, redraw: () => void) {
  const state = view();
  const back = () => { redraw(); receiptItems(code.priceKey, redraw); };
  const guess = sizeFromText(code.text);
  const listId = state.list.id;
  const open = state.list.status === 'done' ? [] : state.list.lines.filter((l) => !l.done);
  const likely = likelyLines(code, open);
  const rest = open.filter((l) => !likely.includes(l));
  const items = [...state.items].sort((a, b) => itemLabel(a).localeCompare(itemLabel(b)));
  const itemOf = (l: Line) => state.items.find((i) => i.id === (l.itemId ?? l.plan?.itemId));
  const lineOption = (l: Line) => {
    const it = itemOf(l);
    return h('option', { value: `line:${l.id}` }, it ? `${l.text} (${itemLabel(it)})` : `${l.text} (new item)`);
  };
  const start = code.itemId ? `item:${code.itemId}` : likely[0] ? `line:${likely[0].id}` : '';

  const pick = h('select', { value: start },
    h('option', { value: '' }, 'Choose…'),
    open.length > 0 && h('optgroup', { label: 'On the shopping list' }, ...likely.map(lineOption), ...rest.map(lineOption)),
    items.length > 0 && h('optgroup', { label: 'Price book' }, ...items.map((i) => h('option', { value: `item:${i.id}` }, itemLabel(i)))),
    h('option', { value: 'new' }, 'New item named from the receipt'),
  );
  const size = h('input', { type: 'number', step: 'any', min: 0, max: 100000, inputmode: 'decimal', value: code.size ?? guess?.size ?? '' });
  const unit = h('select', { value: code.unit ?? guess?.unit ?? 'oz' }, ...UNITS.map((u) => h('option', { value: u }, u)));
  const perishable = h('input', { type: 'checkbox' });

  const newItem = (named?: string) => {
    const id = uid();
    const name = named ? { brand: '', product: named.slice(0, 80) } : itemFromText(code.text);
    dispatch({ type: 'putItem', item: { id, ...name, variant: '', aliases: '', perishable: perishable.checked, genericOk: true } });
    return id;
  };

  openDialog(code.text,
    h('p', { class: 'hint' }, `${keyLabel(state.stores, code.priceKey)} · ${money(code.last.price)} a pack`,
      code.last.sale !== undefined ? `, ${money(code.last.sale)} with savings` : '', ` on ${code.last.date}`),
    h('form', {
      onsubmit: (e: Event) => {
        e.preventDefault();
        if (!pick.value) return;
        let itemId: string;
        if (pick.value === 'new') itemId = newItem();
        else if (pick.value.startsWith('item:')) itemId = pick.value.slice(5);
        else {
          const line = state.list.lines.find((l) => l.id === pick.value.slice(5));
          if (!line) return;
          itemId = itemOf(line)?.id ?? newItem(line.text);
          // The list line now means this item, so the split uses the receipt price.
          if (line.itemId !== itemId) dispatch({ type: 'pickItem', listId, lineId: line.id, itemId, date: today() });
        }
        const sized = Number(size.value) > 0 ? { size: Number(size.value), unit: unit.value as Unit } : {};
        dispatch({ type: 'linkCode', priceKey: code.priceKey, code: code.code, link: { itemId, ...sized } });
        back();
      },
    },
      field('Pair with', pick),
      check('Perishable (for a new item)', perishable),
      h('div', { class: 'pair' }, field('Pack size', size), field('Unit', unit)),
      h('p', { class: 'hint' }, 'The pack size makes the price comparable by unit; it can be added later. For meat and other packs priced by weight, use a typical pack.'),
      h('div', { class: 'row' },
        h('button', { class: 'pri' }, 'Pair'),
        !code.itemId && button('Create item from receipt', () => {
          pick.value = 'new';
          pick.form?.requestSubmit();
        }),
        !code.ignore && button('Not something we compare', () => {
          dispatch({ type: 'linkCode', priceKey: code.priceKey, code: code.code, link: { ignore: true } });
          back();
        }),
        (code.itemId || code.ignore) && button('Unpair', () => {
          dispatch({ type: 'linkCode', priceKey: code.priceKey, code: code.code, link: null });
          back();
        }),
        button('Later', back),
      ),
    ),
  );
}
