import { dueStaples, staples, type Purchase, type Staple } from '../shared/staples.ts';
import { button, h, openDialog, today, uid } from './dom.ts';
import { api, dispatch, view } from './store.ts';

// Suggest what looks due, from the receipts brought in. Nothing is added
// unless a person ticks it.

const every = (n: number) => (n % 7 === 0 && n >= 14 ? `every ${n / 7} weeks` : n >= 60 ? `every ${Math.round(n / 30)} months` : `every ${n} days`);

export function staplesDialog(redraw: () => void) {
  const body = h('div', {}, h('p', { class: 'hint' }, 'Reading your receipts…'));
  openDialog('Staples', body);
  api<{ purchases: Purchase[] }>('/api/purchases', {}).then(({ purchases }) => {
    const state = view();
    const date = today();
    const all = staples(purchases, state.codes ?? [], state.items, date);
    const open = state.list.status === 'open';
    const onList = [...state.list.lines.filter((l) => !l.done), ...(state.next ?? [])].map((l) => ({ text: l.text, itemId: l.itemId ?? l.plan?.itemId }));
    const due = dueStaples(all, date, onList);
    const dueAnyway = new Set(dueStaples(all, date, []));
    const later = all.filter((s) => !s.stopped && !dueAnyway.has(s));
    const stopped = all.filter((s) => s.stopped);
    const picks = new Map<Staple, HTMLInputElement>();
    const row = (s: Staple, pick: boolean) => {
      const box = h('input', { type: 'checkbox', checked: pick });
      if (pick) picks.set(s, box);
      return h('li', { class: 'card' },
        h('label', {}, pick && box, ' ', h('b', {}, `${s.qty > 1 ? `${s.qty} ` : ''}${s.text}`)),
        h('span', {}, `Bought ${s.times} times, ${every(s.every)}. Last ${s.last}${s.stopped ? '' : `, next about ${s.due}`}.`),
      );
    };
    const add = () => {
      const chosen = [...picks].filter(([, b]) => b.checked).map(([s]) => s);
      if (!chosen.length) return;
      dispatch(...chosen.map((s) => ({ type: 'addLine' as const, listId: state.list.id, lineId: uid(), date, text: s.text.slice(0, 120), qty: Math.min(99, s.qty) })));
      redraw();
      staplesDialog(redraw);
    };
    body.replaceChildren(
      h('p', { class: 'hint' }, all.length
        ? 'From your receipts: things bought on three or more days, and how often. Tick what you need; nothing is added on its own.'
        : 'Nothing bought three times yet. Import receipts on the Prices tab (Amazon order history works well), then look again.'),
      ...(due.length ? [
        h('h3', {}, `Due now (${due.length})`),
        h('ul', { class: 'cards' }, ...due.map((s) => row(s, open))),
        open ? h('div', { class: 'row' }, button('Add ticked to the list', add, 'pri')) : h('p', { class: 'hint' }, 'The list is not open, so nothing can be added now.'),
      ] : all.length ? [h('p', {}, 'Nothing looks due.')] : []),
      ...(later.length ? [h('details', {}, h('summary', {}, `Not due yet (${later.length})`), h('ul', { class: 'cards' }, ...later.map((s) => row(s, false))))] : []),
      ...(stopped.length ? [h('details', {}, h('summary', {}, `No longer bought (${stopped.length})`), h('ul', { class: 'cards' }, ...stopped.map((s) => row(s, false))))] : []),
    );
  }).catch(() => body.replaceChildren(h('p', { class: 'hint' }, 'Staples need a connection to read your receipts.')));
}
