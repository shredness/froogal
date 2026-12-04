import { describe, expect, it } from 'vitest';
import { matchItems } from '../src/shared/matching.ts';
import { applyOp, isOp, type Action } from '../src/shared/ops.ts';
import { chooseStops, planLine, priceOn, totals } from '../src/shared/pricing.ts';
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
    run(s, { type: 'finish', listId });
    run(s, { type: 'newList', listId, newId: 'list-2' });
    add(s, 'z', 'mayo');
    expect(s.list).toMatchObject({ id: 'list-2', lines: [] });
  });
});

describe('op validation', () => {
  const ok = { id: 'x', type: 'addLine', listId: 'l', lineId: 'a', text: 'milk', qty: 1, date: DAY };
  it('accepts a well-formed op', () => expect(isOp(ok)).toBe(true));
  it.each([
    ['unknown type', { ...ok, type: 'dropTables' }],
    ['inherited type', { ...ok, type: 'toString' }],
    ['extra field', { ...ok, admin: true }],
    ['huge text', { ...ok, text: 'x'.repeat(500) }],
    ['bad quantity', { ...ok, qty: -1 }],
    ['prototype key', { id: 'x', type: 'setOffer', itemId: 'a', priceKey: '__proto__', offer: null }],
  ])('rejects %s', (_, op) => expect(isOp(op)).toBe(false));
});
