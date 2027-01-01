import { keyLabel } from '../shared/pricing.ts';
import { byMonth, type Trip } from '../shared/savings.ts';
import { h, money, openDialog } from './dom.ts';
import { api, view } from './store.ts';

// What splitting the shopping saved, per trip and per month, from receipts.

const signed = (n: number) => (n < 0 ? `−${money(-n)}` : money(n));
const day = (d: string, options: Intl.DateTimeFormatOptions) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { ...options, timeZone: 'UTC' });
const short = (d: string) => day(d, { month: 'short', day: 'numeric' });
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function savingsDialog() {
  const body = h('div', {}, h('p', { class: 'hint' }, 'Reading your receipts…'));
  openDialog('Savings', body);
  api<{ trips: Trip[] }>('/api/savings', {}).then(({ trips }) => show(body, trips))
    .catch(() => body.replaceChildren(h('p', { class: 'hint' }, 'Savings need a connection to read your receipts.')));
}

function show(body: HTMLElement, trips: Trip[]) {
  const { stores } = view();
  const label = (k: string) => keyLabel(stores, k);

  const verdict = (t: Trip) => {
    if (!t.best) return 'Nothing to compare yet';
    const best = label(t.best);
    if (t.saved < 0) return `${money(-t.saved)} more than buying it all at ${best}`;
    if (t.saved > 0) return `${money(t.saved)} less than buying it all at ${best}`;
    return t.stores.length === 1 && t.stores[0] === t.best ? `${best} was already the best single store` : `The same as buying it all at ${best}`;
  };
  const leftOut = (t: Trip) => [
    t.left.price && `${t.left.price} without a recent price at every store compared`,
    t.left.unpaired && `${t.left.unpaired} not in the price book`,
    t.left.size && `${t.left.size} without a pack size`,
  ].filter(Boolean).join(', ');

  const tripCard = (t: Trip) => {
    const skipped = leftOut(t);
    return h('li', { class: 'card' },
      h('div', { class: 'sum' }, h('b', {}, `${short(t.from)}${t.to === t.from ? '' : ` to ${short(t.to)}`}`), h('b', {}, t.best ? signed(t.saved) : '–')),
      h('span', {}, `${t.stores.map(label).join(' + ')} · ${money(t.spent)} spent`),
      h('span', {}, verdict(t)),
      h('span', {}, `Counts ${t.lines.length} of ${plural(t.items, 'item')}${skipped ? `. Left out: ${skipped}` : ''}.`),
      t.perishable > 0.005 && h('span', {}, `Perishables made up ${money(t.perishable)}: only saved if you used it all.`),
      t.lines.length > 0 && h('details', {}, h('summary', {}, 'Item by item'),
        h('ul', { class: 'history' }, ...t.lines.map((l) => h('li', {},
          h('div', { class: 'sum' }, h('b', {}, l.text), h('b', {}, signed(l.there - l.paid))),
          h('span', {}, `${money(l.paid)} at ${label(l.priceKey)}${l.priceKey === t.best ? '' : ` · ${money(l.there)} at ${label(t.best!)}`}`),
        )))),
    );
  };

  const months = byMonth(trips);
  const counted = trips.filter((t) => t.best).length;
  const total = trips.reduce((n, t) => n + t.saved, 0);
  body.replaceChildren(...(!trips.length
    ? [h('p', { class: 'empty' }, 'No receipts yet. Import some on the Prices tab.')]
    : [
      h('div', { class: total < 0 ? 'save loss' : 'save' },
        h('strong', {}, counted ? money(Math.abs(total)) : '–'),
        h('span', {}, !counted ? 'Nothing to compare yet'
          : `${total < 0 ? 'more' : 'less'} than buying each of ${plural(counted, 'trip')} at its best single store`)),
      h('p', { class: 'hint' }, 'From receipts only, before tax. Bring in the receipts of every store you went to: a missing one makes a trip look like a one-store trip. ',
        'Items without a recent price at every store compared are left out, not guessed.'),
      ...months.map((m, i) => h('details', { open: i === 0, class: 'month' },
        h('summary', {}, h('div', { class: 'sum' },
          h('b', {}, day(`${m.month}-01`, { month: 'long', year: 'numeric' })),
          h('span', { class: 'hint' }, plural(m.trips.length, 'trip')),
          h('b', {}, m.trips.some((t) => t.best) ? signed(m.saved) : '–'))),
        h('ul', { class: 'cards' }, ...m.trips.map(tripCard)))),
    ]));
}
