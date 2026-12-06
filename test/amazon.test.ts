import { describe, expect, it } from 'vitest';
import { amazonOrders, csvRows, isAmazonOrders, pagePrice, shortTitle } from '../src/shared/amazon.ts';
import { itemFromText, sizeFromText } from '../src/shared/receipts.ts';

// Made up, with the headers Amazon's data request uses (Retail.OrderHistory.1.csv).
const HEAD = '"Order ID","Order Date","Purchase Order Number","Currency","Unit Price","Unit Price Tax","Shipping Charge","Total Discounts","Total Owed","Shipment Item Subtotal","Shipment Item Subtotal Tax","ASIN","Product Condition","Quantity","Payment Instrument Type","Order Status","Shipment Status","Ship Date","Shipping Address","Billing Address","Carrier Name & Tracking Number","Product Name","Gift Message","Gift Sender Name","Gift Recipient Contact Details","Item Serial Number","Buyer Name","Group Name"';
const row = (id: string, date: string, price: string, asin: string, qty: number, status: string, name: string) =>
  `"${id}","${date}","Not Applicable","USD","${price}","0","0","0","${price}","${price}","0","${asin}","New","${qty}","Visa","${status}","Shipped","${date}","addr","addr","UPS","${name.replace(/"/g, '""')}","","","","","Buyer",""`;
const CSV = [
  HEAD,
  row('111-1', '2026-11-02T15:01:00Z', '12.99', 'B000OATS01', 2, 'Closed', 'Quaker Old Fashioned Oats, Heart Healthy, 42 Ounce (Pack of 2)'),
  row('111-1', '2026-11-02T15:01:00Z', '24.99', 'B000CABLE1', 1, 'Closed', 'USB-C Cable, 6 ft, Braided'),
  row('222-2', '2026-10-20T09:00:00Z', '7.49', 'B000OIL001', 1, 'Closed', 'Kirkland Signature Extra Virgin Olive Oil, 2 Liter'),
  row('333-3', '2026-10-21T09:00:00Z', '5.00', 'B000CANCEL', 1, 'Cancelled', 'Cancelled Thing, 10 Ounce'),
  row('444-4', '2024-01-05T09:00:00Z', '3.00', 'B000OLD001', 1, 'Closed', 'Old Beans, 15 Ounce'),
].join('\r\n');

describe('Amazon order history', () => {
  it('reads quoted CSV', () => {
    expect(csvRows('a,"b ""c""",d\r\n"x\ny",2,3\n')).toEqual([['a', 'b "c"', 'd'], ['x\ny', '2', '3']]);
  });

  it('knows the file and reads one receipt per order, newest first', () => {
    expect(isAmazonOrders(CSV)).toBe(true);
    expect(isAmazonOrders('E 1234567 KS EGGS 8.99')).toBe(false);
    const got = amazonOrders(CSV);
    expect(got.orders).toBe(4);
    expect(got.receipts.map((r) => r.date)).toEqual(['2026-11-02', '2026-10-20', '2024-01-05']);
    expect(got.receipts[0]!.lines).toEqual([
      { code: 'B000OATS01', text: 'Quaker Old Fashioned Oats, 42 Ounce (Pack of 2)', qty: 2, amount: 25.98, savings: 0 },
      { code: 'B000CABLE1', text: 'USB-C Cable', qty: 1, amount: 24.99, savings: 0 },
    ]);
  });

  it('keeps recent orders and items with a pack size when asked', () => {
    const got = amazonOrders(CSV, { since: '2026-01-01', sizedOnly: true });
    expect(got.unsized).toBe(1);
    expect(got.receipts.flatMap((r) => r.lines.map((l) => l.code))).toEqual(['B000OATS01', 'B000OIL001']);
  });

  it('shortens titles but keeps the size, and reads Amazon sizes', () => {
    expect(shortTitle('Kirkland Signature Extra Virgin Olive Oil, 2 Liter')).toBe('Kirkland Signature Extra Virgin Olive Oil, 2 Liter');
    expect(sizeFromText('Quaker Old Fashioned Oats, 42 Ounce (Pack of 2)')).toEqual({ size: 84, unit: 'oz' });
    expect(sizeFromText('Tide Pods, 81 Count')).toEqual({ size: 81, unit: 'ct' });
    expect(sizeFromText('Juice, 59 Fl Oz')).toEqual({ size: 59, unit: 'fl oz' });
    expect(sizeFromText('Rice, 20 Pounds')).toEqual({ size: 20, unit: 'lb' });
    expect(itemFromText('Quaker Old Fashioned Oats, 42 Ounce (Pack of 2)')).toEqual({ brand: '', product: 'Quaker Old Fashioned Oats' });
  });
});

describe('price check from a copied page', () => {
  it('reads Amazon price and unit price, and snaps to the printed size', () => {
    const page = `Amazon.com : Quaker Old Fashioned Oats, 42 Ounce (Pack of 2) : Grocery
      Visit the Quaker Store 4.8 out of 5 stars
      -12% $12.99$12.99 ($0.15$0.15 / Ounce)
      List Price: $14.79 Get Fast, Free Shipping`;
    expect(pagePrice(page)).toEqual({ price: 12.99, size: 84, unit: 'oz', unitPrice: 0.15 });
  });

  it('works out the size from the unit price when none is printed, and per 100 g', () => {
    expect(pagePrice('Coffee beans $18.40 ($0.46 / ounce)')).toEqual({ price: 18.4, size: 40, unit: 'oz', unitPrice: 0.46 });
    expect(pagePrice('Chocolate $4.00 ($1.60 / 100 g)')).toEqual({ price: 4, size: 250, unit: 'g', unitPrice: 0.016 });
    expect(pagePrice('Store site: Peanut Butter 16 oz $3.99 $0.25/oz')).toEqual({ price: 3.99, size: 16, unit: 'oz', unitPrice: 0.25 });
  });

  it('falls back to the first price', () => {
    expect(pagePrice('Bananas $0.29 each')?.price).toBe(0.29);
    expect(pagePrice('no prices here')).toBeUndefined();
  });
});
