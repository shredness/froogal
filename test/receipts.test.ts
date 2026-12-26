import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db.ts';
import { applyOp, isOp, type Action, type Op } from '../src/shared/ops.ts';
import { linesFromItems } from '../src/client/pdf.ts';
import { itemFromText, parseReceipt, parseReceipts, sizeFromText } from '../src/shared/receipts.ts';
import { allowed } from '../src/shared/roles.ts';
import { emptyState, type State } from '../src/shared/types.ts';

// Receipts here are made up, laid out like the real ones.
const COSTCO = `
Costco Wholesale
Anytown #123
12/03/2026 18:42
E 1234567 KS ORG EGGS 24CT 8.99 N
E 1234567 KS ORG EGGS 24CT 8.99 N
  765432 KS BATH TISSUE 30PK 24.99 Y
  345678 /765432 5.00-
E 1112223 GREEK YOGURT 48OZ 7.49 N
SUBTOTAL 50.46
TAX 1.31
**** TOTAL 51.77
VISA 51.77
INSTANT SAVINGS 5.00
`;

const MARKET = `
SUPERMARKET 01/15/26
BANANAS 1.98 F
2 @ 0.99
STORE MILK GAL 3.49 F
BONUS CARD SAVINGS 0.50-
PEANUT BUTTER 16 OZ 4.29 F
TOTAL 9.26
`;

describe('reading a receipt', () => {
  it('reads Costco lines, repeats and instant savings', () => {
    const r = parseReceipt(COSTCO);
    expect(r.date).toBe('2026-12-03');
    expect(r.total).toBe(51.77);
    expect(r.lines).toEqual([
      { code: '1234567', text: 'KS ORG EGGS 24CT', qty: 2, amount: 17.98, savings: 0 },
      { code: '765432', text: 'KS BATH TISSUE 30PK', qty: 1, amount: 24.99, savings: 5 },
      { code: '1112223', text: 'GREEK YOGURT 48OZ', qty: 1, amount: 7.49, savings: 0 },
    ]);
    expect(r.skipped).toEqual([]);
  });

  it('reads receipts without item numbers, quantity lines and savings under a product', () => {
    const r = parseReceipt(MARKET);
    expect(r.date).toBe('2026-01-15');
    expect(r.lines).toEqual([
      { code: 'BANANAS', text: 'BANANAS', qty: 2, amount: 1.98, savings: 0 },
      { code: 'STORE MILK GAL', text: 'STORE MILK GAL', qty: 1, amount: 3.49, savings: 0.5 },
      { code: 'PEANUT BUTTER 16 OZ', text: 'PEANUT BUTTER 16 OZ', qty: 1, amount: 4.29, savings: 0 },
    ]);
  });

  it('keeps savings it cannot place where you can see them', () => {
    const r = parseReceipt('E 1234567 KS ORG EGGS 8.99 N\n345678 /9999999 2.00-');
    expect(r.lines[0]!.savings).toBe(0);
    expect(r.skipped).toEqual(['345678 /9999999 2.00-']);
  });

  it('splits receipts dated above their products', () => {
    const two = `Costco 11/02/2026\nE 1234567 KS ORG EGGS 8.99 N\nTOTAL 8.99\nVISA 8.99\nCostco 11/20/2026\n765432 KS BATH TISSUE 24.99 Y\n345678 /765432 5.00-\nSUBTOTAL 19.99\nTAX 1.30\n**** TOTAL 21.29`;
    const r = parseReceipts(two);
    expect(r.map((x) => [x.date, x.lines.map((l) => l.code), x.total])).toEqual([
      ['2026-11-02', ['1234567'], 8.99],
      ['2026-11-20', ['765432'], 21.29],
    ]);
    expect(r[1]!.lines[0]!.savings).toBe(5);
  });

  it('splits receipts dated below their totals, as on paper', () => {
    const two = `${COSTCO}\nWAREHOUSE 123\nE 1112223 GREEK YOGURT 48OZ 7.49 N\nTOTAL TAX 0.00\n**** TOTAL 7.49\n12/05/2026 10:01`;
    const r = parseReceipts(two);
    expect(r.map((x) => [x.date, x.lines.length, x.total])).toEqual([['2026-12-03', 3, 51.77], ['2026-12-05', 1, 7.49]]);
  });

  it('keeps one receipt whole', () => {
    expect(parseReceipts(COSTCO)).toHaveLength(1);
    expect(parseReceipts(COSTCO)[0]!.lines).toHaveLength(3);
  });

  it('rebuilds lines from a PDF page', () => {
    const at = (str: string, x: number, y: number, width = str.length * 5) => ({ str, transform: [1, 0, 0, 10, x, y], width, height: 10 });
    expect(linesFromItems([
      at('8.99', 200, 700), at('E', 10, 700), at('1234567', 30, 701), at('KS ORG', 80, 700, 30), at('EGGS', 110, 700),
      at('TOTAL', 10, 680), at('8.99', 200, 680),
    ])).toEqual(['E 1234567 KS ORGEGGS 8.99', 'TOTAL 8.99']);
  });

  it('names items from receipt descriptions', () => {
    expect(itemFromText('KS ORG EGGS 24CT')).toEqual({ brand: 'Kirkland', product: 'Org Eggs' });
    expect(itemFromText('GREEK YOGURT 48OZ')).toEqual({ brand: '', product: 'Greek Yogurt' });
  });

  it('reads pack sizes printed in descriptions', () => {
    expect(sizeFromText('GREEK YOGURT 48OZ')).toEqual({ size: 48, unit: 'oz' });
    expect(sizeFromText('KS BATH TISSUE 30PK')).toEqual({ size: 30, unit: 'ct' });
    expect(sizeFromText('OLIVE OIL 2 L')).toEqual({ size: 2, unit: 'l' });
    expect(sizeFromText('JUICE 64 FL OZ')).toEqual({ size: 64, unit: 'fl oz' });
    expect(sizeFromText('BANANAS')).toBeUndefined();
    expect(sizeFromText('STORE MILK GAL')).toEqual({ size: 1, unit: 'gal' });
    expect(sizeFromText('CIDER HALF GAL')).toEqual({ size: 0.5, unit: 'gal' });
  });
});

const ctx = { by: 'Runner', at: '2026-12-06T00:00:00Z' };

function family(): State {
  return {
    ...emptyState(),
    stores: [{ id: 's1', name: 'Costco', chain: 'Costco', address: '', priceKey: 'costco' }],
    items: [{ id: 'eggs', brand: 'Kirkland', product: 'eggs', variant: '', aliases: '', perishable: true, genericOk: true, offers: {} }],
  };
}

const receipt = (date: string, amount: number, savings = 0, receiptId = `r${date.replace(/-/g, '')}`): Action => ({
  type: 'addReceipt', receiptId, priceKey: 'costco', date,
  lines: [{ code: '1234567', text: 'KS ORG EGGS 24CT', qty: 2, amount, savings }],
});
const link: Action = { type: 'linkCode', priceKey: 'costco', code: '1234567', link: { itemId: 'eggs', size: 24, unit: 'ct' } };
const op = (a: Action, n = 0) => ({ ...a, id: `op${n}` }) as Op;

describe('receipt prices', () => {
  it('waits for a link, then prices the item per pack', () => {
    const state = family();
    applyOp(state, op(receipt('2026-12-03', 17.98)), ctx);
    expect(state.items[0]!.offers).toEqual({});
    expect(state.codes).toMatchObject([{ code: '1234567', receipts: 1, last: { date: '2026-12-03', price: 8.99 } }]);
    applyOp(state, op(link), ctx);
    expect(state.items[0]!.offers.costco).toEqual({ price: 8.99, size: 24, unit: 'ct', source: 'receipt', seen: '2026-12-03' });
  });

  it('counts instant savings as a sale for that day only', () => {
    const state = family();
    applyOp(state, op(receipt('2026-12-03', 17.98, 4)), ctx);
    applyOp(state, op(link), ctx);
    expect(state.items[0]!.offers.costco).toMatchObject({ price: 8.99, sale: 6.99, saleEnd: '2026-12-03' });
  });

  it('never lets an older receipt replace a newer price', () => {
    const state = family();
    applyOp(state, op(link), ctx); // no product yet: ignored
    applyOp(state, op(receipt('2026-12-03', 17.98)), ctx);
    applyOp(state, op(link), ctx);
    applyOp(state, op(receipt('2025-06-01', 15.98)), ctx);
    expect(state.items[0]!.offers.costco!.price).toBe(8.99);
    expect(state.codes![0]!.receipts).toBe(2);
    applyOp(state, op({ type: 'setOffer', itemId: 'eggs', priceKey: 'costco', offer: { price: 9.49, size: 24, unit: 'ct', source: 'shelf', seen: '2026-12-05' } }), ctx);
    applyOp(state, op(receipt('2026-12-04', 17.98)), ctx);
    expect(state.items[0]!.offers.costco!.source).toBe('shelf');
    applyOp(state, op(receipt('2026-12-06', 19.98)), ctx);
    expect(state.items[0]!.offers.costco).toMatchObject({ price: 9.99, source: 'receipt', seen: '2026-12-06' });
  });

  it('pairs without a pack size, keeping a size already saved', () => {
    const state = family();
    applyOp(state, op(receipt('2026-12-03', 17.98)), ctx);
    const bare: Action = { type: 'linkCode', priceKey: 'costco', code: '1234567', link: { itemId: 'eggs' } };
    expect(isOp(op(bare))).toBe(true);
    applyOp(state, op(bare), ctx);
    expect(state.items[0]!.offers.costco).toEqual({ price: 8.99, source: 'receipt', seen: '2026-12-03' });
    applyOp(state, op({ type: 'setOffer', itemId: 'eggs', priceKey: 'costco', offer: { price: 8.99, size: 24, unit: 'ct', source: 'shelf', seen: '2026-12-03' } }), ctx);
    applyOp(state, op(receipt('2026-12-06', 19.98)), ctx);
    expect(state.items[0]!.offers.costco).toEqual({ price: 9.99, size: 24, unit: 'ct', source: 'receipt', seen: '2026-12-06' });
  });

  it('skips products the family does not compare, and forgets links to deleted items', () => {
    const state = family();
    applyOp(state, op(receipt('2026-12-03', 17.98)), ctx);
    applyOp(state, op({ type: 'linkCode', priceKey: 'costco', code: '1234567', link: { ignore: true } }), ctx);
    expect(state.codes![0]!.ignore).toBe(true);
    applyOp(state, op(link), ctx);
    expect(state.codes![0]!.ignore).toBeUndefined();
    applyOp(state, op({ type: 'deleteItem', itemId: 'eggs' }), ctx);
    expect(state.codes![0]!.itemId).toBeUndefined();
  });

  it('checks receipts strictly and keeps them for runners', () => {
    expect(isOp(op(receipt('2026-12-03', 17.98)))).toBe(true);
    expect(isOp(op(link))).toBe(true);
    expect(isOp(op(receipt('2026-12-03', 17.98, 17.98)))).toBe(false); // savings as big as the price
    expect(isOp({ ...op(receipt('2026-12-03', 17.98)), lines: [] })).toBe(false);
    expect(isOp(op({ ...link, code: 'eggs; drop' } as Action))).toBe(false);
    expect(isOp(op({ ...link, link: { itemId: 'eggs', size: 0, unit: 'ct' } } as Action))).toBe(false);
    expect(allowed({ runner: false }, { type: 'addReceipt' })).toBe(false);
    expect(allowed({ runner: false }, { type: 'linkCode' })).toBe(false);
    expect(allowed({ runner: true }, { type: 'addReceipt' })).toBe(true);
  });
});

describe('the server keeps receipts', () => {
  it('stores each receipt once and records receipt prices in the history', () => {
    const dir = mkdtempSync(join(tmpdir(), 'froogal-receipts-'));
    const db = openDb(dir);
    db.apply([op({ type: 'putItem', item: { ...family().items[0]!, offers: undefined } as never }, 1)], (s, o) => applyOp(s, o, ctx), 1e6);
    const run = (ops: Op[]) => db.apply(ops, (s, o) => { applyOp(s, o, ctx); db.trackPrices(s, o, 'Runner'); }, 1e6);
    run([op(receipt('2026-12-03', 17.98), 2), op(link, 3)]);
    run([op(receipt('2026-12-03', 17.98), 4)]); // brought in again
    run([op(receipt('2026-12-06', 19.98), 5)]);
    expect(db.purchases('costco').map((p) => p.date)).toEqual(['2026-12-06', '2026-12-03']);
    expect(db.allPurchases().map((p) => [p.priceKey, p.date])).toEqual([['costco', '2026-12-03'], ['costco', '2026-12-06']]);
    expect(db.priceHistory('eggs', 'costco').map((p) => [p.offer.price, p.offer.seen, p.by])).toEqual([
      [9.99, '2026-12-06', 'Runner'],
      [8.99, '2026-12-03', 'Runner'],
    ]);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
