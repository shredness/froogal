import { describe, expect, it } from 'vitest';
import { expandUpcE, findBarcode, sameBarcode, validBarcode, weighedLabel } from '../src/shared/barcode.ts';
import { isStale, lastPaid, toCheck } from '../src/shared/fresh.ts';
import { applyOp, isOp, type Action, type Op } from '../src/shared/ops.ts';
import { planLine, priceOn } from '../src/shared/pricing.ts';
import { parseReceipt } from '../src/shared/receipts.ts';
import { standing } from '../src/shared/shelf.ts';
import { emptyState, type Item, type Offer, type State } from '../src/shared/types.ts';

const DAY = '2026-12-20';
const ctx = { by: 'Sam', at: `${DAY}T10:00:00Z` };
const offer = (price: number, size: number, seen = DAY, more: Partial<Offer> = {}): Offer => ({ price, size, unit: 'oz', source: 'shelf', seen, ...more });
const item = (id: string, offers: Item['offers'], more: Partial<Item> = {}): Item => ({
  id, brand: '', product: id, variant: '', aliases: '', perishable: false, genericOk: true, offers, ...more,
});
const state = (...items: Item[]): State => ({
  ...emptyState(),
  stores: [
    { id: 's1', name: 'Costco', chain: 'Costco', address: '', priceKey: 'costco' },
    { id: 's2', name: 'Market', chain: 'Market', address: '', priceKey: 'market' },
  ],
  items,
});
let n = 0;
const run = (s: State, a: Action) => {
  const op = { ...a, id: `op${n++}` } as Op;
  expect(isOp(op)).toBe(true);
  applyOp(s, op, ctx);
};

describe('old prices', () => {
  it('go stale sooner for perishables', () => {
    expect(isStale({ perishable: false }, offer(1, 1, '2026-10-20'), DAY)).toBe(false);
    expect(isStale({ perishable: true }, offer(1, 1, '2026-10-20'), DAY)).toBe(true);
    expect(isStale({ perishable: false }, offer(1, 1, '2026-09-01'), DAY)).toBe(true);
  });
  it('are marked when they decide where a line goes, and still count', () => {
    const s = state(item('rice', { costco: offer(5, 100, '2026-06-01'), market: offer(6, 100) }));
    expect(planLine({ text: 'rice', qty: 1 }, s, DAY)).toMatchObject({ priceKey: 'costco', stale: ['costco'] });
    s.items[0]!.offers.costco!.seen = DAY;
    expect(planLine({ text: 'rice', qty: 1 }, s, DAY).stale).toBeUndefined();
  });
  it('do not keep a sale with no end date going for good', () => {
    const o = offer(5, 10, '2026-12-10', { sale: 3 });
    expect(priceOn(o, DAY)!.price).toBe(3);
    expect(priceOn(o, '2026-12-30')!.price).toBe(5);
  });
  it('never replace a newer one, unless its date is impossible', () => {
    const s = state(item('rice', { market: offer(6, 100, '2026-12-19') }));
    run(s, { type: 'setOffer', itemId: 'rice', priceKey: 'market', offer: offer(4, 100, '2026-12-01') });
    expect(s.items[0]!.offers.market!.price).toBe(6);
    s.items[0]!.offers.market!.seen = '2031-01-01';
    run(s, { type: 'setOffer', itemId: 'rice', priceKey: 'market', offer: offer(4, 100) });
    expect(s.items[0]!.offers.market!.price).toBe(4);
  });
});

describe('what to check at a store', () => {
  it('puts gaps on the list first, then old prices', () => {
    const s = state(
      item('rice', { costco: offer(5, 100) }),
      item('tea', { market: offer(5, 100, '2026-01-01') }),
      item('soap', { market: offer(5, 100) }),
      item('jam', { market: { price: 3, source: 'receipt', seen: DAY } }),
      item('nuts', { costco: offer(9, 40) }, { brand: 'Kirkland' }),
    );
    for (const text of ['rice', 'soap', 'jam', 'nuts']) run(s, { type: 'addLine', listId: 'list-1', lineId: text, text, qty: 1, date: DAY });
    expect(toCheck(s, 'market', DAY).map((c) => [c.item.id, c.why, c.onList])).toEqual([['rice', 'none', true], ['jam', 'size', true], ['tea', 'old', false]]);
  });
});

describe('a price read off the shelf', () => {
  it('is set against the cheapest other store by unit price', () => {
    const it_ = item('rice', { costco: offer(5, 100), market: offer(9, 100) });
    const keys = ['costco', 'market'];
    expect(standing(it_, 'market', offer(2, 20), keys, DAY)).toMatchObject({ cheapestHere: false, gap: 0.5, best: { priceKey: 'costco' } });
    expect(standing(it_, 'market', { ...offer(2, 20), unit: 'ct' }, keys, DAY)).toMatchObject({ apart: true, gap: 0 });
    expect(standing(it_, 'market', offer(1, 40), keys, DAY)!.cheapestHere).toBe(true);
  });
});

describe('barcodes', () => {
  it('are checked and matched however they are written', () => {
    expect(validBarcode('036000291452')).toBe(true);
    expect(validBarcode('036000291453')).toBe(false);
    expect(sameBarcode('036000291452', '0036000291452')).toBe(true);
    expect(expandUpcE('04252614')).toBe('042100005264');
    expect(validBarcode('042100005264')).toBe(true);
    expect(weighedLabel('212345604998')).toBe(true);
    expect(weighedLabel('036000291452')).toBe(false);
  });
  it('remember each pack, and move when scanned onto another item', () => {
    const s = state(item('rice', {}), item('tea', {}));
    run(s, { type: 'addPack', itemId: 'rice', pack: { barcode: '036000291452', size: 16, unit: 'oz' } });
    run(s, { type: 'addPack', itemId: 'rice', pack: { barcode: '012345678905', size: 64, unit: 'oz' } });
    expect(s.items[0]!.barcode).toBe('036000291452');
    expect(findBarcode(s.items, '0012345678905')).toMatchObject({ item: { id: 'rice' }, pack: { size: 64 } });
    run(s, { type: 'addPack', itemId: 'tea', pack: { barcode: '036000291452' } });
    expect(findBarcode(s.items, '036000291452')!.item.id).toBe('tea');
    // Clearing the barcode by hand undoes a wrong scan; other packs stay.
    const { offers: _, packs: __, barcode: ___, ...plain } = s.items[1]!;
    run(s, { type: 'putItem', item: plain });
    expect(findBarcode(s.items, '036000291452')).toBeUndefined();
    expect(findBarcode(s.items, '012345678905')!.item.id).toBe('rice');
  });
});

describe('things sold by weight', () => {
  it('are priced per pound from a receipt, whichever way it is laid out', () => {
    const a = parseReceipt('BANANAS\n1.23 lb @ 0.59 /lb 0.73 F\nTOTAL 0.73');
    const b = parseReceipt('BANANAS 0.73 F\n1.23 lb @ $0.59/lb\nTOTAL 0.73');
    const want = [{ code: 'BANANAS', text: 'BANANAS', qty: 1, amount: 0.73, savings: 0, weight: { size: 1.23, unit: 'lb' } }];
    expect(a.lines).toEqual(want);
    expect(b.lines).toEqual(want);

    const s = state(item('bananas', {}));
    run(s, { type: 'addReceipt', receiptId: 'r1', priceKey: 'market', date: DAY, lines: a.lines });
    run(s, { type: 'linkCode', priceKey: 'market', code: 'BANANAS', link: { itemId: 'bananas' } });
    expect(s.items[0]!.offers.market).toEqual({ price: 0.59, size: 1, unit: 'lb', source: 'receipt', seen: DAY });
    expect(lastPaid(s.codes, 'bananas')!.last).toEqual({ date: DAY, price: 0.59, per: 'lb' });
  });
});
