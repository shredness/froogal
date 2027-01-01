import { addAgain, pastList, waiting, type PastList } from '../shared/pastlists.ts';
import type { Line } from '../shared/types.ts';
import { button, h, money, openDialog, today, uid } from './dom.ts';
import { api, dispatch, sync, view } from './store.ts';

// Every finished list, newest first, with a way to put things on the list again.

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const day = (at: string) => new Date(at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const cost = (lines: Line[]) => lines.reduce((n, l) => n + (l.plan?.price ?? 0) * l.qty, 0);

export function pastListsDialog() {
  const body = h('div', {}, h('p', { class: 'hint' }, 'Loading…'));
  openDialog('Past lists', body);

  // The list just finished is not kept yet, but it is already past.
  const now = new Date().toISOString();
  const latest = pastList(view(), now);
  const lists: PastList[] = latest ? [latest] : [];
  const open = new Set<string>();
  let before: number | undefined;

  const load = () => api<{ lists: PastList[]; before?: number }>('/api/lists', before === undefined ? {} : { before }).then((page) => {
    lists.push(...page.lists.filter((l) => !lists.some((o) => o.id === l.id)));
    if (before === undefined && lists[0]) open.add(lists[0].id);
    before = page.before;
    show();
  });

  function again(lines: Line[]) {
    const actions = addAgain(view(), lines, today(), uid);
    if (!actions.length) return;
    dispatch(...actions);
    show();
  }

  function card(list: PastList) {
    const state = view();
    const keys = Object.keys(list.stores);
    const row = (l: Line) => h('li', { class: 'again' },
      h('div', {},
        h('b', {}, l.plan?.itemId ? l.plan.label : l.text, l.qty > 1 && ` ×${l.qty}`),
        h('span', {}, [l.plan?.price && money(l.plan.price * l.qty), l.done ? `got by ${l.done.by}` : 'not bought'].filter(Boolean).join(' · '))),
      waiting(state, l) ? h('span', { class: 'tag' }, 'on the list')
        : h('button', { type: 'button', 'aria-label': `Add ${l.text} again`, onclick: () => again([l]) }, 'Add'));
    const group = (title: string, lines: Line[]) => lines.length > 0 && h('section', {},
      h('h3', {}, title), h('ul', { class: 'history' }, ...lines.map(row)));
    const left = addAgain(state, list.lines, today(), uid).length;
    return h('details', {
      class: 'month', open: open.has(list.id),
      ontoggle: (e: Event) => void ((e.target as HTMLDetailsElement).open ? open.add(list.id) : open.delete(list.id)),
    },
      h('summary', {}, h('div', { class: 'sum' },
        h('b', {}, day(list.finished)),
        h('span', { class: 'hint' }, plural(list.lines.length, 'item')),
        h('b', {}, cost(list.lines) ? money(cost(list.lines)) : '–'))),
      ...keys.map((k) => group(list.stores[k]!, list.lines.filter((l) => l.plan?.priceKey === k))),
      group('No store', list.lines.filter((l) => !l.plan?.priceKey)),
      left > 0 && h('div', { class: 'row' }, button('Add all again', () => again(list.lines))));
  }

  function show() {
    const week = view().list.status === 'open' ? 'this list' : "next week's list";
    body.replaceChildren(...(!lists.length
      ? [h('p', { class: 'empty' }, 'No past lists yet. Each list is kept here once you press Done shopping.')]
      : [
        h('p', { class: 'hint' }, `Totals use the prices the list had, not what the receipt said. Add puts an item on ${week}.`),
        ...lists.map(card),
        ...(before === undefined ? [] : [h('div', { class: 'row' }, button('Show older', () => void load().catch(offline)))]),
      ]));
  }

  const offline = () => {
    if (lists.length) show();
    body.append(h('p', { class: 'hint' }, 'Older lists need a connection.'));
  };
  // Send what is waiting first: it may hold the start of a new list, which is when the last one is kept.
  sync().then(load).catch(() => { body.replaceChildren(); offline(); });
}
