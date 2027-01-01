import { describe, expect, it } from 'vitest';
import { matchItems, parseLine } from '../src/shared/matching.ts';
import { applyOp, isOp, type Action } from '../src/shared/ops.ts';
import { allowed } from '../src/shared/roles.ts';
import { chooseStops, planLine, planList, priceOn, totals } from '../src/shared/pricing.ts';
import { emptyState, type Item, type Offer, type State } from '../src/shared/types.ts';

const DAY = '2026-12-05';
const offer = (price: number, size: number, unit: Offer['unit'], more: Partial<Offer> = {}): Offer => ({
  price, size, unit, source: 'shelf', seen: DAY, ...more,
});
const item = (id: string, brand: string, product: string, offers: Item['offers'], more: Partial<Item> = {}): Item => ({
  id, brand, product, variant: '', aliases: '', perishable: false, genericOk: true, offers, ...more,
});

// All brands and prices here are made up.
function state(): State {
  return {
    ...emptyState(),
    stores: [
      { id: 's1', name: 'Warehouse', chain: 'Costco', address: '', priceKey: 'costco' },
      { id: 's2', name: 'Market A', chain: 'Market', address: '1 Main', priceKey: 'market' },
      { id: 's3', name: 'Market B', chain: 'Market', address: '2 Main', priceKey: 'market' },
      { id: 's4', name: 'Corner', chain: 'Corner', address: '', priceKey: 'corner' },
    ],
    items: [
      item('mayo', "Acme's", 'mayonnaise', { costco: offer(10, 64, 'oz'), market: offer(9, 48, 'oz') }, { aliases: 'mayo' }),
      item('butter', 'Kirkland', 'butter', { costco: offer(9, 4, 'lb') }, { variant: 'Unsalted', perishable: true }),
      item('pb', 'Nutty', 'peanut butter', { market: offer(4, 16, 'oz') }),
      item('chick-e', "Evan's", 'chickpeas', { market: offer(3, 15, 'oz') }),
      item('chick-k', 'Kirkland', 'chickpeas', { costco: offer(8, 120, 'oz') }),
    ],
  };
}

describe('matching never substitutes', () => {
  const ids = (text: string) => {
    const m = matchItems(text, state().items);
    return m.kind === 'match' ? m.items.map((i) => i.id).sort() : m.kind;
  };

  it('keeps peanut butter and butter apart', () => {
    expect(ids('peanut butter')).toEqual(['pb']);
    expect(ids('butter')).toEqual(['butter']);
    expect(ids('salted butter')).toBe('none');
  });
  it('honours a named brand', () => {
    expect(ids("Evan's chickpeas")).toEqual(['chick-e']);
    expect(ids('evans chickpeas')).toEqual(['chick-e']);
  });
  it('lets a generic name compete across brands', () => {
    expect(ids('chickpeas')).toEqual(['chick-e', 'chick-k']);
  });
  it('does not guess for a brand it does not know', () => {
    expect(ids('Goya chickpeas')).toBe('none');
  });
  it('asks when a brand alone covers several products', () => {
    expect(ids('kirkland')).toBe('ambiguous');
  });
  it('skips items not approved as a generic pick', () => {
    const items = state().items.map((i) => (i.id === 'chick-k' ? { ...i, genericOk: false } : i));
    const m = matchItems('chickpeas', items);
    expect(m.kind === 'match' && m.items.map((i) => i.id)).toEqual(['chick-e']);
  });
});

describe('prices', () => {
  const plan = (text: string, s = state(), qty = 1, date = DAY) => planLine({ text, qty }, s, date);

  it('compares by unit price, not sticker price', () => {
    const p = plan('mayo', state(), 2);
    expect(p.priceKey).toBe('costco');
    expect(p.save).toBeCloseTo((9 / 48 - 10 / 64) * 64 * 2);
  });
  it('counts a sale through its end date and not after', () => {
    const o = offer(5, 10, 'oz', { sale: 3, saleEnd: '2026-12-10' });
    expect(priceOn(o, '2026-12-10')!.price).toBe(3);
    expect(priceOn(o, '2026-12-11')!.price).toBe(5);
  });
  it('counts a digital coupon only once clipped', () => {
    const o = offer(5, 10, 'oz', { sale: 3, clipRequired: true });
    expect(priceOn(o, DAY)!.price).toBe(5);
    expect(priceOn({ ...o, clipped: true }, DAY)!.price).toBe(3);
  });
  it('converts pounds to ounces', () => {
    expect(priceOn(offer(8, 2, 'lb'), DAY)!.unitPrice).toBeCloseTo(0.25);
  });
  it('picks no winner when sizes cannot be compared', () => {
    const s = state();
    s.items[0]!.offers.market = { price: 1, source: 'shelf', seen: DAY };
    const p = plan('mayo', s);
    expect(p.status).toBe('check');
    expect(p.priceKey).toBeUndefined();
    expect(p.save).toBe(0);
  });
  it('flags a win over a costco.com price as one to check', () => {
    const s = state();
    s.items[0]!.offers.costco = offer(20, 64, 'oz', { source: 'website' });
    expect(plan('mayo', s)).toMatchObject({ priceKey: 'market', checkShelf: 'costco' });
  });
  it('measures savings against the next-cheapest, not the dearest', () => {
    const s = state();
    s.items[0]!.offers.corner = offer(100, 64, 'oz');
    expect(plan('mayo', s).otherKey).toBe('market');
  });
  it('splits perishable savings out of the total', () => {
    const a = { status: 'ok' as const, label: '', save: 2, perishable: true };
    expect(totals([a, { ...a, save: 3, perishable: false }])).toEqual({ save: 5, perishable: 2 });
  });
  it('limits stops, keeping as many lines covered as it can', () => {
    const s = { ...state(), maxStops: 1 };
    const lines = ['mayo', 'peanut butter', 'chickpeas'].map((text) => ({ text, qty: 1 }));
    expect(chooseStops(lines, s, DAY)).toEqual(['market']);
  });
});

describe('size hints', () => {
  const ids = (text: string) => {
    const m = matchItems(text, state().items);
    return m.kind === 'match' ? m.items.map((i) => i.id).sort() : m.kind;
  };

  it.each(['mayo 32oz', 'mayo 32 oz', 'mayo 1.5 lbs', "acme's mayo 2 gal", 'mayo 16 fl oz', 'mayo 1l', 'peanut butter 16 oz.'])(
    'ignores the size in %s',
    (text) => expect(ids(text)).not.toBe('none'),
  );
  it('still refuses unknown words next to a size', () => {
    expect(ids('salted butter 1 lb')).toBe('none');
  });
  it('matches nothing from a size alone', () => expect(ids('32oz')).toBe('none'));
  it('keeps a leading count apart from a leading size', () => {
    expect(parseLine('2 fage')).toEqual({ qty: 2, text: 'fage' });
    expect(parseLine('3x mayo 32oz')).toEqual({ qty: 3, text: 'mayo 32oz' });
    expect(parseLine('1 gal milk')).toEqual({ qty: 1, text: '1 gal milk' });
    expect(parseLine('2 1 gal milk')).toEqual({ qty: 2, text: '1 gal milk' });
    expect(parseLine('12 oz coffee')).toEqual({ qty: 1, text: '12 oz coffee' });
    expect(parseLine('milk 1%')).toEqual({ qty: 1, text: 'milk 1%' });
  });
});

describe('fewer stops for small savings', () => {
  // Market is cheapest for everything but chickpeas, where Corner saves 5¢.
  function shops(): State {
    const s = state();
    s.items = [
      item('mayo', "Acme's", 'mayonnaise', { market: offer(5, 48, 'oz'), corner: offer(6, 48, 'oz') }, { aliases: 'mayo' }),
      item('pb', 'Nutty', 'peanut butter', { market: offer(4, 16, 'oz'), corner: offer(5, 16, 'oz') }),
      item('chick', "Evan's", 'chickpeas', { market: offer(3, 15, 'oz'), corner: offer(2.95, 15, 'oz') }),
      item('tea', 'Leafy', 'tea', { corner: offer(4, 20, 'ct') }),
    ];
    s.stores = s.stores.filter((x) => x.priceKey !== 'costco');
    return s;
  }
  const lines = (...texts: string[]) => texts.map((text) => ({ text, qty: 1 }));

  it('splits for any saving when no minimum is set', () => {
    const plans = planList(lines('mayo', 'peanut butter', 'chickpeas').map((l, i) => ({ ...l, id: `l${i}`, addedBy: 'x' })), shops(), DAY);
    expect(plans.get('l2')!.priceKey).toBe('corner');
  });
  it('folds a stop saving under the minimum into the next-cheapest', () => {
    const s = { ...shops(), minStopSavings: 5 };
    expect(chooseStops(lines('mayo', 'peanut butter', 'chickpeas'), s, DAY)).toEqual(['market']);
    const plans = planList(lines('mayo', 'chickpeas').map((l, i) => ({ ...l, id: `l${i}`, addedBy: 'x' })), s, DAY);
    expect(plans.get('l1')).toMatchObject({ priceKey: 'market', otherKey: 'corner' });
  });
  it('keeps a stop that saves enough', () => {
    const s = { ...shops(), minStopSavings: 4 };
    expect(chooseStops([{ text: 'mayo', qty: 5 }, { text: 'chickpeas', qty: 99 }], s, DAY)).toBeUndefined();
  });
  it('folds even the usual store when the other must be visited anyway', () => {
    const s = { ...shops(), minStopSavings: 5 };
    expect(chooseStops(lines('mayo', 'chickpeas', 'tea'), s, DAY)).toEqual(['corner']);
  });
  it('keeps every stop that is the only place to buy something', () => {
    const s = { ...shops(), minStopSavings: 5 };
    s.items.push(item('soap', 'Suds', 'soap', { market: offer(3, 10, 'oz') }));
    expect(chooseStops(lines('soap', 'chickpeas', 'tea'), s, DAY)).toBeUndefined();
  });
  it('does not open a new stop for a small saving on a late line', () => {
    const s = { ...shops(), minStopSavings: 5 };
    const listId = s.list.id;
    applyOp(s, { id: 'a', type: 'addLine', listId, lineId: 'a', text: 'mayo', qty: 1, date: DAY }, { by: 'x', at: DAY });
    applyOp(s, { id: 'f', type: 'finalize', listId, date: DAY }, { by: 'x', at: DAY });
    applyOp(s, { id: 'b', type: 'addLine', listId, lineId: 'b', text: 'chickpeas', qty: 1, date: DAY }, { by: 'x', at: DAY });
    expect(s.list.lines[1]!.plan!.priceKey).toBe('market');
  });
});

describe('big perishable packs', () => {
  // A 4 lb perishable pack is cheaper per pound but costs more to buy.
  function dairy(ratio: number | null): State {
    const s = state();
    s.bulkRatio = ratio;
    s.items = [
      item('cheese', 'Dairy', 'cheese', { costco: offer(12, 64, 'oz'), market: offer(5, 16, 'oz') }, { perishable: true }),
      item('rice', 'Grain', 'rice', { costco: offer(12, 64, 'oz'), market: offer(5, 16, 'oz') }),
    ];
    return s;
  }
  const plan = (text: string, s: State, qty = 1) => planLine({ text, qty }, s, DAY);

  it('goes by unit price when no ratio is set', () => {
    expect(plan('cheese', dairy(null))).toMatchObject({ priceKey: 'costco', wholePack: undefined });
  });
  it('charges a much bigger perishable pack its full price', () => {
    const p = plan('cheese', dairy(2));
    expect(p).toMatchObject({ priceKey: 'market', otherKey: 'costco', wholePack: true });
    expect(p.save).toBeCloseTo(12 - 5);
  });
  it('lets the bulk pack win once enough is wanted', () => {
    expect(plan('cheese', dairy(2), 3).priceKey).toBe('costco');
  });
  it('leaves pantry items on unit price', () => {
    expect(plan('rice', dairy(2)).priceKey).toBe('costco');
  });
  it('lets a pack within the ratio compete on unit price', () => {
    expect(plan('cheese', dairy(4)).priceKey).toBe('costco');
  });
});

describe('family list', () => {
  const listId = 'list-1';
  let n = 0;
  const run = (s: State, a: Action, by = 'Sam') => applyOp(s, { ...a, id: `op${n++}` }, { by, at: `${DAY}T10:00:00Z` });
  const add = (s: State, lineId: string, text: string) => run(s, { type: 'addLine', listId, lineId, text, qty: 1, date: DAY });
  const finalized = () => {
    const s = state();
    add(s, 'a', 'mayo');
    add(s, 'b', 'butter');
    run(s, { type: 'finalize', listId, date: DAY });
    return s;
  };
  const line = (s: State, id: string) => s.list.lines.find((l) => l.id === id)!;

  it('locks prices when finalized', () => {
    const s = finalized();
    run(s, { type: 'setOffer', itemId: 'mayo', priceKey: 'market', offer: offer(1, 48, 'oz') });
    expect(line(s, 'a').plan!.priceKey).toBe('costco');
  });
  it('moves an item the store did not have to the next-best store', () => {
    const s = finalized();
    expect(line(s, 'a').plan!.priceKey).toBe('costco');
    run(s, { type: 'notHere', listId, lineId: 'a', date: DAY });
    expect(line(s, 'a').missing).toEqual(['costco']);
    expect(line(s, 'a').plan!.priceKey).toBe('market');
    // A re-split does not send it back.
    run(s, { type: 'resplit', listId, date: DAY });
    expect(line(s, 'a').plan!.priceKey).toBe('market');
    // Nowhere left: it waits for a look instead of being substituted.
    run(s, { type: 'notHere', listId, lineId: 'a', date: DAY });
    expect(line(s, 'a').plan!.priceKey).toBeUndefined();
    // Reopening starts a fresh trip.
    run(s, { type: 'reopen', listId });
    expect(line(s, 'a').missing).toBeUndefined();
  });
  it('lets a coordinator build the list and say it is ready, and nothing more', () => {
    const coordinator = { runner: false };
    expect(allowed(coordinator, { type: 'addLine' })).toBe(true);
    expect(allowed(coordinator, { type: 'setReady' })).toBe(true);
    for (const type of ['finalize', 'tick', 'notHere', 'setOffer', 'setStores', 'deleteItem', 'newList'] as const) {
      expect(allowed(coordinator, { type })).toBe(false);
      expect(allowed({ runner: true }, { type })).toBe(true);
    }
    const s = state();
    add(s, 'a', 'mayo');
    run(s, { type: 'setReady', listId, ready: true }, 'Kid');
    expect(s.list.ready?.by).toBe('Kid');
    run(s, { type: 'finalize', listId, date: DAY });
    expect(s.list.ready).toBeUndefined();
  });
  it('records who ticked an item', () => {
    const s = finalized();
    run(s, { type: 'tick', listId, lineId: 'a', done: true }, 'Alex');
    expect(line(s, 'a').done!.by).toBe('Alex');
    expect(s.list.status).toBe('shopping');
  });
  it('re-splits only unticked items', () => {
    const s = finalized();
    add(s, 'c', 'mayo');
    run(s, { type: 'tick', listId, lineId: 'a', done: true });
    run(s, { type: 'setOffer', itemId: 'mayo', priceKey: 'market', offer: offer(1, 48, 'oz') });
    run(s, { type: 'resplit', listId, date: DAY });
    expect(line(s, 'a').plan!.priceKey).toBe('costco');
    expect(line(s, 'c').plan!.priceKey).toBe('market');
  });
it('stays in shopping when refinalized with ticks', () => {    const s = finalized();    run(s, { type: 'tick', listId, lineId: 'a', done: true });    run(s, { type: 'reopen', listId });    run(s, { type: 'finalize', listId, date: DAY });    expect(s.list.status).toBe('shopping');  });
  it('can be reopened to fix a mistake', () => {
    const s = finalized();
    run(s, { type: 'reopen', listId });
    run(s, { type: 'editLine', listId, lineId: 'a', text: 'peanut butter', qty: 3, date: DAY });
    expect(line(s, 'a')).toMatchObject({ text: 'peanut butter', qty: 3 });
    expect(line(s, 'a').plan).toBeUndefined();
  });
  it('does not allow ticking an open list', () => {
    const s = state();
    add(s, 'a', 'mayo');
    run(s, { type: 'tick', listId, lineId: 'a', done: true });
    expect(line(s, 'a').done).toBeUndefined();
  });
  it('ignores a late change meant for an earlier list', () => {
    const s = finalized();
    for (const lineId of ['a', 'b']) run(s, { type: 'tick', listId, lineId, done: true });
    run(s, { type: 'finish', listId });
    run(s, { type: 'newList', listId, newId: 'list-2' });
    add(s, 'z', 'mayo');
    expect(s.list).toMatchObject({ id: 'list-2', lines: [] });
  });
  describe('next week', () => {
    const move = (s: State, lineId: string, to: 'this' | 'next', id = listId) => run(s, { type: 'moveLine', listId: id, lineId, to, date: DAY });
    const later = (s: State, lineId: string, text: string) => run(s, { type: 'addLine', listId, lineId, text, qty: 2, date: DAY, next: true });
    const buy = (s: State, lineId: string) => run(s, { type: 'tick', listId, lineId, done: true });
    const nextList = (s: State) => {
      run(s, { type: 'finish', listId });
      run(s, { type: 'newList', listId, newId: 'list-2' });
    };

    it('takes a line off this trip and starts the next list with it', () => {
      const s = finalized();
      run(s, { type: 'notHere', listId, lineId: 'a', date: DAY });
      move(s, 'a', 'next');
      later(s, 'c', 'chickpeas');
      expect(s.list.lines.map((l) => l.id)).toEqual(['b']);
      run(s, { type: 'resplit', listId, date: DAY });
      buy(s, 'b');
      nextList(s);
      expect(s.list).toEqual({ id: 'list-2', status: 'open', lines: [
        { id: 'a', text: 'mayo', qty: 1, addedBy: 'Sam' },
        { id: 'c', text: 'chickpeas', qty: 2, addedBy: 'Sam' },
      ] });
      expect(s.next).toBeUndefined();
    });
    it('can come back, and is priced if the list is already finalized', () => {
      const s = finalized();
      move(s, 'a', 'next');
      move(s, 'a', 'this');
      expect(s.next).toEqual([]);
      expect(line(s, 'a').plan!.priceKey).toBe('costco');
    });
    it('leaves a bought line where it is', () => {
      const s = finalized();
      run(s, { type: 'tick', listId, lineId: 'a', done: true });
      move(s, 'a', 'next');
      expect(line(s, 'a').done).toBeDefined();
      expect(s.next).toBeUndefined();
    });
    it('can be edited, matched and removed while it waits, even after shopping', () => {
      const s = finalized();
      later(s, 'c', 'beans');
      later(s, 'd', 'tea');
      buy(s, 'a');
      buy(s, 'b');
      run(s, { type: 'finish', listId });
      run(s, { type: 'editLine', listId, lineId: 'c', text: 'chickpeas', qty: 3, date: DAY });
      run(s, { type: 'pickItem', listId, lineId: 'c', itemId: 'chick-e', date: DAY });
      run(s, { type: 'removeLine', listId, lineId: 'd' });
      later(s, 'e', 'mayo');
      expect(s.next).toEqual([
        { id: 'c', text: 'chickpeas', qty: 3, itemId: 'chick-e', addedBy: 'Sam' },
        { id: 'e', text: 'mayo', qty: 2, addedBy: 'Sam' },
      ]);
    });
    it('keeps what an offline phone sends after the next list was started', () => {
      const s = finalized();
      move(s, 'a', 'next');
      buy(s, 'b');
      nextList(s);
      run(s, { type: 'editLine', listId, lineId: 'a', text: 'mayo', qty: 4, date: DAY });
      later(s, 'c', 'chickpeas');
      // Already put off once: a second phone saying so does not push it another week.
      move(s, 'a', 'next');
      expect(s.list.lines.map((l) => [l.id, l.qty])).toEqual([['a', 4], ['c', 2]]);
      expect(s.next).toBeUndefined();
    });
    it('gets what was not bought when the trip is closed', () => {
      const s = finalized();
      later(s, 'c', 'chickpeas');
      run(s, { type: 'notHere', listId, lineId: 'b', date: DAY });
      buy(s, 'a');
      run(s, { type: 'finish', listId });
      expect(s.list.lines.map((l) => l.id)).toEqual(['a']);
      expect(s.next!.map((l) => l.id)).toEqual(['c', 'b']);
      expect(s.next![1]).toEqual({ id: 'b', text: 'butter', qty: 1, addedBy: 'Sam' });
    });
    it('gives back what an offline phone had already bought', () => {
      const s = finalized();
      buy(s, 'b');
      run(s, { type: 'finish', listId });
      run(s, { type: 'tick', listId, lineId: 'a', done: true }, 'Alex');
      expect(s.next).toEqual([]);
      expect(s.list.status).toBe('done');
      expect(line(s, 'a')).toMatchObject({ done: { by: 'Alex' }, plan: { priceKey: 'costco' } });
    });
    it('is open to coordinators', () => expect(allowed({ runner: false }, { type: 'moveLine' })).toBe(true));
  });
});

describe('op validation', () => {
  const ok = { id: 'x', type: 'addLine', listId: 'l', lineId: 'a', text: 'milk', qty: 1, date: DAY };
  it('accepts a well-formed op', () => expect(isOp(ok)).toBe(true));
  it('accepts the planning settings', () => {
    expect(isOp({ id: 'x', type: 'setMinStopSavings', value: 5 })).toBe(true);
    expect(isOp({ id: 'x', type: 'setBulkRatio', value: null })).toBe(true);
  });
  it('accepts next week ops', () => {
    expect(isOp({ ...ok, next: true })).toBe(true);
    expect(isOp({ id: 'x', type: 'moveLine', listId: 'l', lineId: 'a', to: 'next', date: DAY })).toBe(true);
    expect(isOp({ id: 'x', type: 'moveLine', listId: 'l', lineId: 'a', to: 'never', date: DAY })).toBe(false);
  });
  it.each([
    ['unknown type', { ...ok, type: 'dropTables' }],
    ['inherited type', { ...ok, type: 'toString' }],
    ['extra field', { ...ok, admin: true }],
    ['huge text', { ...ok, text: 'x'.repeat(500) }],
    ['bad quantity', { ...ok, qty: -1 }],
    ['prototype key', { id: 'x', type: 'setOffer', itemId: 'a', priceKey: '__proto__', offer: null }],
    ['negative minimum saving', { id: 'x', type: 'setMinStopSavings', value: -1 }],
    ['bulk ratio of one', { id: 'x', type: 'setBulkRatio', value: 1 }],
  ])('rejects %s', (_, op) => expect(isOp(op)).toBe(false));
});
