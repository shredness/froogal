import { itemLabel } from '../shared/matching.ts';
import { keyLabel, planList, priceKeys, priceOn, totals } from '../shared/pricing.ts';
import { isOp, type Action } from '../shared/ops.ts';
import type { Line, Plan, State, Store } from '../shared/types.ts';
import { editItem, editLine } from './editors.ts';
import { button, closeDialog, field, h, money, openDialog, perUnit, today, uid } from './dom.ts';
import { chainKey, storesNear, type Found } from './osm.ts';
import { api, data, dispatch, forget, sync, view } from './store.ts';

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
  return out;
}

function row(state: State, line: Line, plan: Plan) {
  const ticking = state.list.status === 'final' || state.list.status === 'shopping';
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
      h('span', { class: 'name' }, label, line.qty > 1 && ` ×${line.qty}`),
      h('span', { class: 'price' }, plan.price ? money(plan.price * line.qty) : ''),
      h('span', { class: 'detail' }, ...detail(state, plan), line.done && ` · got by ${line.done.by}`),
    ),
  );
}

export function listView(): Node[] {
  const state = view();
  const list = state.list;
  const live = planList(list.lines, state, today());
  const planOf = (l: Line) => l.plan ?? live.get(l.id)!;
  const { save, perishable } = totals(list.lines.map(planOf));
  const listId = list.id;
  const date = today();

  const names = { open: 'Open: anyone can add', final: 'Finalized', shopping: 'Shopping now', done: 'Done' };
  const actions: Node[] = [];
  if (list.status === 'open' && list.lines.length) {
    actions.push(button('Finalize list', () => dispatch({ type: 'finalize', listId, date }), 'pri'));
  }
  if (list.status === 'final' || list.status === 'shopping') {
    actions.push(
      button('Done shopping', () => confirm('Close this list?') && dispatch({ type: 'finish', listId }), 'pri'),
      button('Reopen to edit', () => dispatch({ type: 'reopen', listId })),
      button('Re-split unticked', () => dispatch({ type: 'resplit', listId, date })),
    );
  }
  if (list.status === 'done') {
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

  if (!state.stores.length) out.push(h('p', { class: 'empty' }, 'Choose your stores on the Stores tab to see where each item goes.'));
  if (!list.lines.length) out.push(h('p', { class: 'empty' }, 'The list is empty.'));

  const placed = new Set<string>();
  for (const key of priceKeys(state.stores)) {
    const lines = list.lines.filter((l) => planOf(l).priceKey === key);
    if (!lines.length) continue;
    lines.forEach((l) => placed.add(l.id));
    const where = state.stores.filter((s) => s.priceKey === key).map((s) => s.address || s.name).join(' or ');
    const sum = lines.reduce((n, l) => n + (planOf(l).price ?? 0) * l.qty, 0);
    out.push(h('section', { class: 'receipt' },
      h('h2', {}, keyLabel(state.stores, key)),
      h('p', { class: 'hint' }, where),
      h('ul', {}, ...lines.map((l) => row(state, l, planOf(l)))),
      h('div', { class: 'total' }, h('span', {}, `${lines.length} item${lines.length > 1 ? 's' : ''}`), h('span', {}, money(sum))),
    ));
  }

  const rest = list.lines.filter((l) => !placed.has(l.id));
  if (rest.length) {
    out.push(h('section', { class: 'receipt attention' },
      h('h2', {}, 'Needs a look'),
      h('p', { class: 'hint' }, 'Nothing is substituted. Tap a line to fix it.'),
      h('ul', {}, ...rest.map((l) => row(state, l, planOf(l)))),
    ));
  }
  return out;
}

/** "2 fage" is two packs of fage. */
export function parseLine(raw: string): { qty: number; text: string } {
  const m = raw.trim().match(/^(\d{1,2})(?:\s*x\s+|\s+)(.+)$/i);
  return {
    qty: m ? Math.max(1, Number(m[1])) : 1,
    text: (m ? m[2]! : raw.trim()).slice(0, 120),
  };
}

export function addLines(textBlock: string) {
  const listId = view().list.id;
  const actions: Action[] = textBlock.split('\n').map((l) => l.trim()).filter(Boolean).map((raw) => ({
    type: 'addLine', listId, lineId: uid(), date: today(), ...parseLine(raw),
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

export function pricesView(): Node[] {
  const state = view();
  const picker = h('input', {
    type: 'file', accept: '.json,application/json', hidden: true,
    onchange: () => picker.files?.[0] && importBook(picker.files[0]),
  });
  const items = [...state.items].sort((a, b) => itemLabel(a).localeCompare(itemLabel(b)));
  return [
    h('div', { class: 'row' },
      button('Add item', () => editItem(undefined), 'pri'),
      button('Import', () => picker.click()),
      button('Export', exportBook),
      picker,
    ),
    !items.length ? h('p', { class: 'empty' }, 'No items yet. Add one, or import a price book.') : h('ul', { class: 'cards' },
      ...items.map((item) => h('li', {}, h('button', { type: 'button', class: 'card', onclick: () => editItem(item.id) },
        h('b', {}, itemLabel(item)),
        h('span', {}, priceKeys(state.stores).map((key) => {
          const offer = item.offers[key];
          const p = offer && priceOn(offer, today());
          return p && `${keyLabel(state.stores, key)} ${perUnit(p.unitPrice, p.baseUnit)}`;
        }).filter(Boolean).join(' · ') || 'No prices'),
      ))),
    ),
  ];
}

// ---- stores ----

let found: Found[] = [];
let lookup = '';
let redraw = () => {};
export const onRedraw = (fn: () => void) => (redraw = fn);

export async function searchZip(zip: string) {
  found = [];
  lookup = 'Looking…';
  redraw();
  try {
    found = await storesNear(zip);
    lookup = found.length ? '' : 'No grocery stores listed there. Add yours by hand.';
  } catch (e) {
    lookup = e instanceof Error && e.name === 'Error' ? e.message : 'Lookup needs a connection.';
  }
  redraw();
}

function addStore(name: string, chain: string, address: string) {
  dispatch({
    type: 'setStores',
    stores: [...view().stores, {
      id: uid(), name: name.slice(0, 80), chain: chain.slice(0, 80), address: address.slice(0, 200), priceKey: chainKey(chain),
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
        button('Remove', () => confirm(`Remove ${s.name}?`) && set(state.stores.filter((o) => o !== s))),
      ),
    );
  });

  const results = found.filter((f) => !have.has(`${f.name}|${f.address}`)).map((f) =>
    h('li', { class: 'card' },
      h('b', {}, f.name),
      h('span', {}, `${f.miles.toFixed(1)} mi${f.address ? ' · ' + f.address : ''}`),
      h('div', { class: 'row' }, button('Add', () => addStore(f.name, f.chain, f.address))),
    ));

  const max = h('select', {
    value: state.maxStops ?? '',
    onchange: () => dispatch({ type: 'setMaxStops', value: max.value ? Number(max.value) : null }),
  },
    h('option', { value: '' }, 'No limit'),
    ...[1, 2, 3, 4].filter((n) => n < keys.length || n === state.maxStops).map((n) => h('option', { value: n }, String(n))),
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
  ].filter((n) => n !== null);
}

// ---- family ----

async function invite() {
  try {
    const { url } = await api<{ url: string }>('/api/invite', {});
    openDialog('Invite someone',
      h('p', {}, 'Send this link to one person. It works once and expires in 48 hours.'),
      h('input', { readonly: true, value: url, onfocus: (e: Event) => (e.target as HTMLInputElement).select() }),
      h('div', { class: 'row' },
        typeof navigator.share === 'function' &&
          button('Share', () => void navigator.share({ title: 'Join our grocery list', url }).catch(() => {}), 'pri'),
        button('Copy', () => void navigator.clipboard.writeText(url)),
      ),
    );
  } catch (e) {
    alert(e instanceof Error && e.name === 'Error' ? e.message : 'Inviting needs a connection.');
  }
}

export function familyView(signedOut: () => void): Node[] {
  const me = data.me!;
  return [
    h('h2', {}, 'Family'),
    h('ul', { class: 'cards' }, ...data.members.map((m) => h('li', { class: 'card' },
      h('b', {}, m.name),
      h('span', {}, [m.owner && 'owner', m.id === me.id && 'this phone'].filter(Boolean).join(' · ')),
      me.owner && !m.owner && h('div', { class: 'row' }, button('Remove', () => {
        if (confirm(`Sign ${m.name} out?`)) void api('/api/revoke', { id: m.id }).then(sync, () => alert('That needs a connection.'));
      })),
    ))),
    h('div', { class: 'row' },
      me.owner && button('Invite someone', () => void invite(), 'pri'),
      button('Sign out this phone', () => {
        const warning = me.owner
          ? 'Sign out? You will need a recovery link from the server to get back in.'
          : 'Sign out? You will need a new invite to return.';
        if (!confirm(warning)) return;
        void api('/api/signout', {}).then(() => { forget(); signedOut(); }, () => alert('That needs a connection.'));
      }),
    ),
  ];
}
