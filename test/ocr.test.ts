import { describe, expect, it } from 'vitest';
import { cleanLine, joinPhotos, offBy, rows, snapCodes, type ReadLine } from '../src/shared/ocr.ts';
import { parseReceipt } from '../src/shared/receipts.ts';
import type { StoreCode } from '../src/shared/types.ts';

const read = (...texts: string[]): ReadLine[] => texts.map((text) => ({ text, sure: 95 }));

describe('reading a photo', () => {
  it.each([
    ['E 1234567 KS ORG EGGS 24CT 8,99 N', '1234567 KS ORG EGGS 24CT 8.99 N'],
    ['4 E 1112223 GREEK YOGURT 480Z 7.49 N FE', '1112223 GREEK YOGURT 48OZ 7.49 N'],
    ['! 345678 /765432 5.00—', '345678 /765432 5.00-'],
    ['E 12345G7 ALMONDS 1O.99 N |', '1234567 ALMONDS 10.99 N'],
    ['PEANUT BUTTER 16 0Z 4.29 F', 'PEANUT BUTTER 16 OZ 4.29 F'],
    ['2.04 1b @ 1.49 /1b 3.04 F', '2.04 lb @ 1.49 /lb 3.04 F'],
    ['SUBT0TAL 90.91', 'SUBTOTAL 90.91'],
    ['**** T0TA1 92.22', 'TOTAL 92.22'],
    ['1000 ISLAND DRESSING 3.99', '1000 ISLAND DRESSING 3.99'],
    ['2 @ 0.99', '2 @ 0.99'],
  ])('puts right %s', (raw, want) => expect(cleanLine(raw)).toBe(want));

  it('puts a name and its far-off price back on one line, and drops scraps', () => {
    const at = (text: string, x0: number, y0: number, confidence = 90) => ({ text, confidence, bbox: { x0, y0, y1: y0 + 30 } });
    expect(rows([at('8.99 N', 900, 104, 60), at('MILK', 10, 100), at('EGGS', 10, 160), at('~~', 0, 400, 10)]))
      .toEqual([{ text: 'MILK 8.99 N', sure: 60 }, { text: 'EGGS', sure: 90 }]);
  });

  it('joins photos of a long receipt, keeping the overlap once', () => {
    const joined = joinPhotos([
      read('COSTCO', '111111 AAA 1.00 N', '222222 BBB 2.00 N', '333333 CCC 3.00 N', '4444'),
      read('222222 BBB 2.00 F', '333333 CCC 3.00', '444444 DDD 4.00 N', 'SUBTOTAL 10.00', 'TOTAL 10.00'),
      read('111111 AAA 1.00 N', 'TOTAL 1.00'),
    ]);
    expect(joined).toHaveLength(2);
    const [one, two] = joined.map((l) => parseReceipt(l.map((x) => x.text).join('\n')));
    expect(one!.lines.map((l) => [l.code, l.qty])).toEqual([['111111', 1], ['222222', 1], ['333333', 1], ['444444', 1]]);
    expect(offBy(one!)).toBe(0);
    expect(two!.lines).toHaveLength(1);
  });

  it('checks the lines against the printed total', () => {
    const off = (text: string) => offBy(parseReceipt(text));
    expect(off('AAA 10.00\nCOUPON 1.00-\nSUBTOTAL 9.00')).toBe(0); // printed after savings
    expect(off('AAA 10.00\nCOUPON 1.00-\nSUBTOTAL 10.00')).toBe(0); // printed before
    expect(off('AAA 70.00\nBBB 5.00\nSUBTOTAL 15.00')).toBe(60); // 10.00 read as 70.00
    expect(off('AAA 10.00\nTOTAL 10.63')).toBe(0);
    expect(off('AAA 10.00\nTOTAL 20.00')).toBe(-10);
    expect(off('AAA 10.00')).toBeUndefined();
  });

  it('keeps a known product through a look-alike misreading, and never guesses between products', () => {
    const known = (code: string, text: string): StoreCode => ({ priceKey: 'm', code, text, last: { date: '2026-12-01', price: 1 }, receipts: 1 });
    const line = (code: string, text: string) => ({ code, text, qty: 1, amount: 1, savings: 0 });
    const book = [known('SOY MILK', 'SOY MILK'), known('MILK 2PCT', 'MILK 2PCT'), known('1234567', 'KS EGGS 30PK')];
    const codes = snapCodes([line('5OY MILK', '5OY MILK'), line('MILK 1PCT', 'MILK 1PCT'), line('1234587', 'KS EGGS 30PK'), line('1234567', 'KS EGGS 36PK')], book);
    expect(codes.map((l) => l.code)).toEqual(['SOY MILK', 'MILK 1PCT', '1234567', '1234567']);
    expect(codes[3]!.text).toBe('KS EGGS 30PK');
  });
});
