import { age, isStale, lastPaid } from '../shared/fresh.ts';
import { itemLabel, parseLine } from '../shared/matching.ts';
import { keyLabel, planList, priceKeys, priceOn, totals } from '../shared/pricing.ts';
import { isOp, type Action } from '../shared/ops.ts';
import type { Item, Line, Plan, State, Store } from '../shared/types.ts';
import { editItem, editLine } from './editors.ts';
import { button, closeDialog, field, h, money, openDialog, perUnit, today, uid } from './dom.ts';
import { lookUpPrices, lookupRunning } from './lookup.ts';
import { importReceipt, receiptItems } from './receipts.ts';
import { editSearch } from './checkstore.ts';
import { shelfPrice } from './shelf.ts';
import { pastListsDialog } from './pastlists.ts';
import { savingsDialog } from './savings.ts';
import { staplesDialog } from './staples.ts';
import { compareDialog } from './compare.ts';
import { chainKey, storesNear, type Found } from './osm.ts';
import { api, data, dispatch, forget, isRunner, sync, view } from './store.ts';

// ---- list ----

function detail(state: State, plan: Plan): (Node | string)[] {
  const tag = (text: string, warn = false) => h('span', { class: warn ? 'tag warn' : 'tag' }, text);
  if (plan.status === 'unmatched') return ['Not in the price book'];
  if (plan.status === 'ambiguous') return [tag('pick which one', true)];
  if (plan.status === 'unpriced') return ['No price yet'];
  if (plan.status === 'check') return [tag('check sizes', true), ' cannot compare by unit price'];

  const out: (Node | string)[] = [`${plan.size ? `${plan.size} ${plan.unit}` : 'pack'} · ${perUnit(plan.unitPrice, plan.baseUnit)}`];
  if (plan.onSale) out.push(' ', tag(plan.saleEnd ? `sale to ${plan.saleEnd.slice(5)}` : 'sale'));
  if (plan.status === 'only') out.push(' · only priced here');
  else if (plan.otherKey) {
    out.push(` · ${keyLabel(state.stores, plan.otherKey)} ${perUnit(plan.otherUnitPrice, plan.baseUnit)}`);
    if (plan.save > 0.005) out.push(' · ', h('em', {}, `saves ${money(plan.save)}`));
  }
  if (plan.checkShelf) out.push(' ', tag(`check ${keyLabel(state.stores, plan.checkShelf)} shelf`, true));
  if (plan.stale) out.push(' ', tag(`old price: ${plan.stale.map((k) => keyLabel(state.stores, k)).join(', ')}`, true));
  if (plan.wholePack) out.push(' ', tag('big perishable packs judged by full price'));
  return out;
}

// Lines a runner had not seen when they last opened the list are marked new.
const SEEN_KEY = 'froogal-seen';
let seenBefore: Set<string> | null = null;
/** Called when the list tab is opened: what was there last time counts as seen. */
export function lookedAtList() {
  const list = view().list;
  let saved: { list: string; lines: string[] } | null = null;
  try { saved = JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null'); } catch {}
  // The first time, nothing is new.
  seenBefore = saved ? new Set(saved.list === list.id ? saved.lines : []) : new Set(list.lines.map((l) => l.id));
  try { localStorage.setItem(SEEN_KEY, JSON.stringify({ list: list.id, lines: list.lines.map((l) => l.id) })); } catch {}
}
const isNew = (line: Line) => isRunner() && !!seenBefore && !seenBefore.has(line.id) && line.addedBy !== data.me?.name;

function row(state: State, line: Line, plan: Plan) {
  const ticking = isRunner() && (state.list.status === 'final' || state.list.status === 'shopping');
  const label = plan.status === 'unmatched' || plan.status === 'ambiguous' ? line.text : plan.label;
  return h('li', { class: line.done ? 'ln done' : 'ln' },
    ticking && h('input', {
      type: 'checkbox',
      checked: !!line.done,
      'aria-label': `Bought ${label}`,
      onchange: (e: Event) =>
        dispatch({ type: 'tick', listId: state.list.id, lineId: line.id, done: (e.target as HTMLInputElement).checked }),
    }),
    h('button', { type: 'button', class: 'what', onclick: () => editLine(line), disabled: state.list.status === 'done' },
      h('span', { class: 'name' }, label, line.qty > 1 && ` ×${line.qty}`, isNew(line) && ' ', isNew(line) && h('span', { class: 'tag' }, 'new')),
      h('span', { class: 'price' }, plan.price ? money(plan.price * line.qty) : ''),
      h('span', { class: 'detail' }, ...detail(state, plan), line.done && ` · got by ${line.done.by}`,
        !!line.missing?.length && ' ',
        !!line.missing?.length && h('span', { class: 'tag warn' }, `not at ${line.missing.map((k) => keyLabel(state.stores, k)).join(', ')}`)),
    ),
    ticking && !line.done && plan.priceKey && h('button', {
      type: 'button', class: 'nothere', title: 'Not on the shelf: move it to the next-best store',
      onclick: () => dispatch({ type: 'notHere', listId: state.list.id, lineId: line.id, date: today() }),
    }, 'Not here'),
  );
}

const closing = (left: number) =>
  left ? `Close this list? ${left} unticked item${left > 1 ? 's move' : ' moves'} to next week.` : 'Close this list?';

export function listView(): Node[] {
  const state = view();
  const list = state.list;
  const live = planList(list.lines, state, today());
  const planOf = (l: Line) => l.plan ?? live.get(l.id)!;
  const { save, perishable } = totals(list.lines.map(planOf));
  const listId = list.id;
  const date = today();

  const names = { open: 'Open: anyone can add', final: 'Finalized', shopping: 'Shopping now', done: 'Done' };
  const runner = isRunner();
  const actions: Node[] = [];
  if (list.status === 'open' && list.lines.length) {
    if (runner) actions.push(button('Finalize list', () => dispatch({ type: 'finalize', listId, date }), 'pri'));
    if (!list.ready) actions.push(button('Ready for the run', () => dispatch({ type: 'setReady', listId, ready: true }), runner ? '' : 'pri'));
    else actions.push(button('Not ready yet', () => dispatch({ type: 'setReady', listId, ready: false })));
  }
  if (list.status === 'open' && (state.codes?.length ?? 0) > 0) actions.push(button('Staples', () => staplesDialog(redraw)));
  if ((state.codes?.length ?? 0) > 0) actions.push(button('Savings', savingsDialog));
  actions.push(button('Past lists', pastListsDialog));
  if (runner && list.status !== 'done' && state.stores.length) actions.push(button('Shelf price', () => shelfPrice()));
  if (!runner) {
    // A coordinator builds the list; the rest is the runner's.
  } else if (list.status === 'final' || list.status === 'shopping') {
    actions.push(
      button('Done shopping', () => confirm(closing(list.lines.filter((l) => !l.done).length)) && dispatch({ type: 'finish', listId }), 'pri'),
      button('Reopen to edit', () => dispatch({ type: 'reopen', listId })),
      button('Re-split unticked', () => dispatch({ type: 'resplit', listId, date })),
    );
  }
  if (list.status === 'done' && runner) {
    actions.push(button('Start a new list', () => dispatch({ type: 'newList', listId, newId: uid() }), 'pri'));
  }

  const out: Node[] = [
    h('div', { class: 'save', 'aria-live': 'polite' },
      h('strong', {}, money(save)),
      h('span', {}, 'saved against the next-cheapest store'),
      perishable > 0.005 && h('span', {}, `${money(perishable)} of that is perishables: only saved if you use it all`),
    ),
    h('div', { class: 'row status' }, h('span', {}, names[list.status]), ...actions),
  ];
  const fresh = list.lines.filter(isNew).length;
  if (list.ready || fresh) {
    out.push(h('p', { class: 'hint' }, [
      list.ready && `Marked ready for the run by ${list.ready.by}.`,
      fresh && `${fresh} new line${fresh > 1 ? 's' : ''} since you last looked.`,
    ].filter(Boolean).join(' ')));
  }

  if (!state.stores.length) out.push(h('p', { class: 'empty' }, 'Choose your stores on the Stores tab to see where each item goes.'));
  if (!list.lines.length) out.push(h('p', { class: 'empty' }, 'The list is empty.'));

  const receipts = h('div', { class: 'receipts' });
  out.push(receipts);
  const placed = new Set<string>();
  for (const key of priceKeys(state.stores)) {
    const lines = list.lines.filter((l) => planOf(l).priceKey === key);
    if (!lines.length) continue;
    lines.forEach((l) => placed.add(l.id));
    const where = state.stores.filter((s) => s.priceKey === key).map((s) => s.address || s.name).join(' or ');
    const sum = lines.reduce((n, l) => n + (planOf(l).price ?? 0) * l.qty, 0);
    receipts.append(h('section', { class: 'receipt' },
      h('h2', {}, keyLabel(state.stores, key)),
      h('p', { class: 'hint' }, where),
      h('ul', {}, ...lines.map((l) => row(state, l, planOf(l)))),
      h('div', { class: 'total' }, h('span', {}, `${lines.length} item${lines.length > 1 ? 's' : ''}`), h('span', {}, money(sum))),
    ));
  }

  const rest = list.lines.filter((l) => !placed.has(l.id));
  if (rest.length) {
    receipts.append(h('section', { class: 'receipt attention' },
      h('h2', {}, 'Needs a look'),
      h('p', { class: 'hint' }, 'Nothing is substituted. Tap a line to fix it.'),
      h('ul', {}, ...rest.map((l) => row(state, l, planOf(l)))),
    ));
  }
  const next = state.next ?? [];
  if (next.length) {
    receipts.append(h('section', { class: 'receipt later' },
      h('h2', {}, 'Next week'),
      h('p', { class: 'hint' }, 'Not part of this trip. These start the next list.'),
      h('ul', {}, ...next.map((l) => h('li', { class: 'ln' },
        h('button', { type: 'button', class: 'what', onclick: () => editLine(l) },
          h('span', { class: 'name' }, l.text, l.qty > 1 && ` ×${l.qty}`),
          h('span', { class: 'detail' }, `Added by ${l.addedBy}`)),
      ))),
    ));
  }
  return out;
}

export function addLines(textBlock: string, next = false) {
  const listId = view().list.id;
  const actions: Action[] = textBlock.split('\n').map((l) => l.trim()).filter(Boolean).map((raw) => ({
    type: 'addLine', listId, lineId: uid(), date: today(), ...parseLine(raw), ...(next ? { next } : {}),
  }));
  if (actions.length) dispatch(...actions);
}

// ---- price book ----

interface Book {
  stores?: Store[];
  items?: ({ id: string; offers?: Record<string, unknown> } & Record<string, unknown>)[];
}

function importBook(file: File) {
  void file.text().then((text) => {
    const book = JSON.parse(text) as Book;
    const actions: Action[] = [];
    if (book.stores?.length && !view().stores.length) actions.push({ type: 'setStores', stores: book.stores });
    for (const { offers, ...item } of book.items ?? []) {
      actions.push({ type: 'putItem', item: item as never });
      for (const [priceKey, offer] of Object.entries(offers ?? {})) {
        actions.push({ type: 'setOffer', itemId: item.id, priceKey, offer: offer as never });
      }
    }
    // All or nothing: one bad entry rejects the file.
    if (!actions.length || actions.some((a) => !isOp({ ...a, id: 'check' }))) throw new Error('bad book');
    dispatch(...actions);
    alert(`Imported ${book.items?.length ?? 0} items.`);
  }).catch(() => alert('That file is not a Froogal price book.'));
}

function exportBook() {
  const { stores, items } = view();
  const url = URL.createObjectURL(new Blob([JSON.stringify({ stores, items }, null, 2)], { type: 'application/json' }));
  h('a', { href: url, download: `froogal-prices-${today()}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Show only items with a price old enough to check again. */
let onlyOld = false;

export function pricesView(): Node[] {
  const state = view();
  const picker = h('input', {
    type: 'file', accept: '.json,application/json', hidden: true,
    onchange: () => picker.files?.[0] && importBook(picker.files[0]),
  });
  const items = [...state.items].sort((a, b) => itemLabel(a).localeCompare(itemLabel(b)));
  const codes = state.codes ?? [];
  const waiting = codes.filter((c) => !c.itemId && !c.ignore).length;
  const date = today();
  const keys = priceKeys(state.stores);
  const oldAt = (item: Item) => keys.filter((k) => item.offers[k] && isStale(item, item.offers[k], date));
  const old = items.filter((i) => oldAt(i).length);
  if (!old.length) onlyOld = false;
  const card = (item: Item) => {
    const paid = lastPaid(codes, item.id);
    const stale = oldAt(item);
    return h('button', { type: 'button', class: 'card', onclick: () => (onlyOld ? shelfPrice({ itemId: item.id, priceKey: stale[0] }) : editItem(item.id)) },
      h('b', {}, itemLabel(item)),
      h('span', {}, keys.map((key) => {
        const offer = item.offers[key];
        const p = offer && priceOn(offer, date);
        return p && `${keyLabel(state.stores, key)} ${perUnit(p.unitPrice, p.baseUnit)}`;
      }).filter(Boolean).join(' · ') || 'No prices'),
      paid && h('span', {}, `Last paid ${money(paid.last.sale ?? paid.last.price)}${paid.last.per ? ` per ${paid.last.per}` : ''} at ${keyLabel(state.stores, paid.priceKey)}, ${age(paid.last.date, date)}`),
      stale.length > 0 && h('span', {}, ...stale.map((k) => h('span', { class: 'tag warn' }, `recheck ${keyLabel(state.stores, k)}: ${age(item.offers[k]!.seen, date)}`))),
    );
  };
  return [
    h('div', { class: 'row' },
      state.stores.length > 0 && button('Shelf price', () => shelfPrice(), 'pri'),
      button('Add item', () => editItem(undefined), state.stores.length ? '' : 'pri'),
      h('button', { type: 'button', disabled: lookupRunning(), onclick: () => void lookUpPrices(redraw) },
        lookupRunning() ? 'Looking up…' : 'Look up prices'),
      button('Import receipts', () => importReceipt(redraw)),
      (state.codes?.length ?? 0) > 0 && button('Compare what you buy', () => compareDialog(redraw)),
      codes.length > 0 && button(waiting ? `Receipt items (${waiting} new)` : 'Receipt items',
        () => receiptItems(undefined, redraw), waiting ? 'warn' : ''),
      button('Import', () => picker.click()),
      button('Export', exportBook),
      picker,
    ),
    ...(old.length ? [h('div', { class: 'row' },
      button(onlyOld ? 'Show all items' : `Recheck old prices (${old.length})`, () => { onlyOld = !onlyOld; redraw(); }, onlyOld ? '' : 'warn'))] : []),
    !items.length ? h('p', { class: 'empty' }, 'No items yet. Add one, or import a price book.')
      : h('ul', { class: 'cards' }, ...(onlyOld ? old : items).map((item) => h('li', {}, card(item)))),
  ];
}

// ---- stores ----

let found: Found[] = [];
let lookup = '';
let redraw = () => {};
export const onRedraw = (fn: () => void) => (redraw = fn);

let latest = 0;

export async function searchZip(zip: string, radius: number) {
  const mine = ++latest; // a newer search replaces an older one still running
  found = [];
  lookup = 'Looking…';
  redraw();
  try {
    const all = await storesNear(zip, radius, (partial) => {
      if (mine !== latest) return;
      found = partial;
      lookup = 'Still looking…';
      redraw();
    });
    if (mine !== latest) return;
    found = all;
    lookup = all.length ? '' : `No grocery stores listed within ${radius} miles. Try farther, or add yours by hand.`;
  } catch (e) {
    if (mine !== latest) return;
    lookup = e instanceof Error && e.name === 'Error' ? e.message : 'Lookup needs a connection.';
  }
  redraw();
}

function addStore(name: string, chain: string, address: string, at?: { lat: number; lon: number }) {
  const where = at && Number.isFinite(at.lat) && Number.isFinite(at.lon) ? { lat: at.lat, lon: at.lon } : {};
  dispatch({
    type: 'setStores',
    stores: [...view().stores, {
      id: uid(), name: name.slice(0, 80), chain: chain.slice(0, 80), address: address.slice(0, 200), priceKey: chainKey(chain), ...where,
    }],
  });
}

function manualStore() {
  const name = h('input', { required: true, maxlength: 80 });
  const address = h('input', { maxlength: 200 });
  openDialog('Add a store', h('form', {
    onsubmit: (e: Event) => {
      e.preventDefault();
      addStore(name.value.trim(), name.value.trim(), address.value.trim());
      closeDialog();
    },
  },
    field('Store name', name),
    field('Address (optional)', address),
    h('button', { class: 'pri' }, 'Add store'),
  ));
}

export function storesView(): Node[] {
  const state = view();
  const set = (stores: Store[]) => dispatch({ type: 'setStores', stores });
  const have = new Set(state.stores.map((s) => `${s.name}|${s.address}`));
  const keys = priceKeys(state.stores);

  const mine = state.stores.map((s) => {
    const sameChain = state.stores.filter((o) => o !== s && chainKey(o.chain) === chainKey(s.chain));
    const shared = sameChain.some((o) => o.priceKey === s.priceKey);
    const own = s.priceKey === s.id;
    return h('li', { class: 'card' },
      h('b', {}, s.name),
      h('span', {}, s.address),
      h('div', { class: 'row' },
        shared && button('Use separate prices', () => set(state.stores.map((o) => (o === s ? { ...o, priceKey: s.id } : o)))),
        own && sameChain.length > 0 &&
          button('Share chain prices', () => set(state.stores.map((o) => (o === s ? { ...o, priceKey: chainKey(s.chain) } : o)))),
        button('Website search', () => editSearch(s.priceKey, closeDialog)),
        button('Remove', () => confirm(`Remove ${s.name}?`) && set(state.stores.filter((o) => o !== s))),
      ),
    );
  });

  const results = found.filter((f) => !have.has(`${f.name}|${f.address}`)).map((f) =>
    h('li', { class: 'card' },
      h('b', {}, f.name),
      h('span', {}, `${f.miles.toFixed(1)} mi${f.address ? ' · ' + f.address : ''}`),
      h('div', { class: 'row' }, button('Add', () => addStore(f.name, f.chain, f.address, f))),
    ));

  const max = h('select', {
    value: state.maxStops ?? '',
    onchange: () => dispatch({ type: 'setMaxStops', value: max.value ? Number(max.value) : null }),
  },
    h('option', { value: '' }, 'No limit'),
    ...[1, 2, 3, 4].filter((n) => n < keys.length || n === state.maxStops).map((n) => h('option', { value: n }, String(n))),
  );

  const minSave = h('select', {
    value: state.minStopSavings ?? '',
    onchange: () => dispatch({ type: 'setMinStopSavings', value: minSave.value ? Number(minSave.value) : null }),
  },
    h('option', { value: '' }, 'Any saving'),
    ...[...new Set([2, 5, 10, 20, state.minStopSavings ?? 5])].sort((a, b) => a - b)
      .map((n) => h('option', { value: n }, `Only if it saves ${money(n)}`)),
  );

  const bulk = h('select', {
    value: state.bulkRatio ?? '',
    onchange: () => dispatch({ type: 'setBulkRatio', value: bulk.value ? Number(bulk.value) : null }),
  },
    h('option', { value: '' }, 'Always by unit price'),
    ...[...new Set([2, 3, 4, state.bulkRatio ?? 2])].sort((a, b) => a - b)
      .map((n) => h('option', { value: n }, `Full price if over ${n}× the smallest pack`)),
  );

  return [
    lookup ? h('p', { class: 'empty', role: 'status' }, lookup) : null,
    results.length ? h('h2', {}, 'Nearby') : null,
    results.length ? h('ul', { class: 'cards' }, ...results) : null,
    results.length ? h('p', { class: 'hint' }, 'Store data © OpenStreetMap contributors.') : null,
    h('h2', {}, 'Your stores'),
    mine.length ? h('ul', { class: 'cards' }, ...mine) : h('p', { class: 'empty' }, 'None yet.'),
    h('div', { class: 'row' }, button('Add a store by hand', manualStore)),
    keys.length > 1 ? field('Most stops per trip', max) : null,
    keys.length > 1 ? field('Add a stop', minSave) : null,
    keys.length > 1 ? field('Big perishable packs', bulk) : null,
  ].filter((n) => n !== null);
}

// ---- family ----

const failed = (e: unknown) => alert(e instanceof Error && e.name === 'Error' ? e.message : 'That needs a connection.');

const copyable = (value: string) =>
  h('input', { readonly: true, value, onfocus: (e: Event) => (e.target as HTMLInputElement).select() });

async function showInvite(who: { name: string; runner: boolean } | { memberId: number }, name: string) {
  try {
    const { url, pin } = await api<{ url: string; pin: string }>('/api/invite', who);
    openDialog(`Invite for ${name}`,
      h('p', {}, `1. Send ${name} this link. It works once and expires in 48 hours.`),
      copyable(url),
      h('div', { class: 'row' },
        typeof navigator.share === 'function' &&
          button('Share link', () => void navigator.share({ title: 'Join our grocery list', url }).catch(() => {}), 'pri'),
        button('Copy link', () => void navigator.clipboard.writeText(url)),
      ),
      h('p', {}, '2. Tell them this code another way, such as in person or on a call. The link is useless without it.'),
      h('p', { class: 'code' }, pin),
    );
  } catch (e) {
    failed(e);
  }
}

const ROLE_HINT = 'Coordinators add to the list. Runners also look up prices, keep stores, finalize and tick items off while shopping.';

function inviteSomeone() {
  const name = h('input', { required: true, maxlength: 40, autocomplete: 'off' });
  const runner = h('input', { type: 'checkbox' });
  openDialog('Invite someone', h('form', {
    onsubmit: (e: Event) => {
      e.preventDefault();
      if (name.value.trim()) void showInvite({ name: name.value.trim(), runner: runner.checked }, name.value.trim());
    },
  },
    field('Their name', name),
    h('label', { class: 'check' }, runner, 'Runner'),
    h('p', { class: 'hint' }, ROLE_HINT),
    h('button', { class: 'pri' }, 'Make invite'),
  ));
}

async function addDevice() {
  try {
    const { code } = await api<{ code: string }>('/api/device', {});
    openDialog('Add one of my devices',
      h('p', {}, `On your other device, open ${location.host} and enter this code. It works once, for 10 minutes.`),
      h('p', { class: 'code' }, `${code.slice(0, 4)}-${code.slice(4)}`),
      h('p', { class: 'hint' }, 'It signs that device in as you, so do not share it.'),
    );
  } catch (e) {
    failed(e);
  }
}

export function familyView(signedOut: () => void): Node[] {
  const me = data.me!;
  const mine = data.members.find((m) => m.id === me.id)?.devices ?? 1;
  const devices = (n = 0) => (n === 1 ? '1 device' : `${n} devices`);
  return [
    h('h2', {}, 'Family'),
    h('ul', { class: 'cards' }, ...data.members.map((m) => h('li', { class: 'card' },
      h('b', {}, m.name),
      h('span', {}, [m.owner && 'owner', isRunner(m) ? 'runner' : 'coordinator', m.id === me.id && 'you', devices(m.devices)].filter(Boolean).join(' · ')),
      me.owner && m.id !== me.id && h('div', { class: 'row' },
        button(isRunner(m) ? 'Make coordinator' : 'Make runner', () =>
          void api('/api/role', { id: m.id, runner: !isRunner(m) }).then(sync, failed)),
        button('New device link', () => void showInvite({ memberId: m.id }, m.name)),
        button('Remove', () => {
          if (confirm(`Remove ${m.name} and sign out their devices?`)) void api('/api/remove', { id: m.id }).then(sync, failed);
        }),
      ),
    ))),
    h('p', { class: 'hint' }, ROLE_HINT),
    h('div', { class: 'row' },
      me.owner && button('Invite someone', inviteSomeone, 'pri'),
      button('Add one of my devices', () => void addDevice()),
    ),
    h('div', { class: 'row' },
      mine > 1 && button('Sign out my other devices', () => {
        if (confirm('Sign out every other device of yours?')) void api('/api/signout-others', {}).then(sync, failed);
      }),
      button('Sign out this device', () => {
        const warning = mine > 1
          ? 'Sign out this device?'
          : me.owner
            ? 'This is your only device. You will need a recovery link from the server to get back in. Sign out?'
            : 'This is your only device. You will need a new link to return. Sign out?';
        if (!confirm(warning)) return;
        void api('/api/signout', {}).then(() => { forget(); signedOut(); }, failed);
      }),
    ),
  ];
}

