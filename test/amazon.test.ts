import { describe, expect, it } from 'vitest';
import { amazonOrders, csvRows, isAmazonOrders, pagePrice, shortTitle, titleSize } from '../src/shared/amazon.ts';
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
      { code: 'B000OATS01', text: 'Quaker Old Fashioned Oats, Heart Healthy, 84 oz', qty: 2, amount: 25.98, savings: 0 },
      { code: 'B000CABLE1', text: 'USB-C Cable, 6 ft, Braided', qty: 1, amount: 24.99, savings: 0 },
    ]);
  });

  it('keeps recent orders and items with a pack size when asked', () => {
    const got = amazonOrders(CSV, { since: '2026-01-01', sizedOnly: true });
    expect(got.unsized).toBe(1);
    expect(got.receipts.flatMap((r) => r.lines.map((l) => l.code))).toEqual(['B000OATS01', 'B000OIL001']);
  });

  it('shortens titles but keeps the size, and reads Amazon sizes', () => {
    expect(shortTitle('Kirkland Signature Extra Virgin Olive Oil, 2 Liter')).toBe('Kirkland Signature Extra Virgin Olive Oil, 2 l');
    expect(sizeFromText('Quaker Old Fashioned Oats, 42 Ounce (Pack of 2)')).toEqual({ size: 84, unit: 'oz' });
    expect(sizeFromText('Tide Pods, 81 Count')).toEqual({ size: 81, unit: 'ct' });
    expect(sizeFromText('Juice, 59 Fl Oz')).toEqual({ size: 59, unit: 'fl oz' });
    expect(sizeFromText('Rice, 20 Pounds')).toEqual({ size: 20, unit: 'lb' });
    expect(itemFromText('Quaker Old Fashioned Oats, 42 Ounce (Pack of 2)')).toEqual({ brand: '', product: 'Quaker Old Fashioned Oats' });
  });
});

// Made up, in the 2025-on data request layout ("Your Amazon Orders/Order History.csv"):
// BOM, alphabetical headers, "Original Quantity", ISO times, discounts written as '-1.10'.
const NEW_HEAD = '\uFEFFASIN,"Billing Address","Carrier Name & Tracking Number",Currency,Department,"Gift Message","Gift Recipient Contact","Gift Sender Name","Item Serial Number","Order Date","Order ID","Order Status","Original Quantity","Payment Method Type","Product Condition","Product Name","Purchase Order Number","Ship Date","Shipment Item Subtotal","Shipment Item Subtotal Tax","Shipment Status","Shipping Address","Shipping Charge","Total Amount","Total Discounts","Unit Price","Unit Price Tax",Website';
const newRow = (o: { asin: string; dept?: string; date?: string; id?: string; status?: string; qty?: number; name: string; price: string; discount?: string; currency?: string; site?: string }) =>
  [o.asin, '"Not Available"', '"Not Available"', o.currency ?? 'USD', `"${o.dept ?? 'Grocery'}"`, '', '', '', '', o.date ?? '2026-11-20T18:04:11Z', o.id ?? '113-0000001-0000001',
    o.status ?? 'Closed', String(o.qty ?? 1), '"Not Available"', 'New', `"${o.name.replace(/"/g, '""')}"`, '"Not Available"', '2026-11-21T09:00:00Z', '50.00', '0', 'Shipped',
    '"Not Available"', '0', o.price, o.discount ?? '0', o.price, '0', o.site ?? 'Amazon.com'].join(',');
const NEW_CSV = [
  NEW_HEAD,
  newRow({ asin: 'B0EGGS0001', qty: 2, name: 'Store Brand Cage Free Brown Eggs, Grade A, 18 Count (Packaging May Vary)', price: '4.29' }),
  newRow({ asin: 'B0BARS0001', name: 'Nut Bars, Almond & Coconut, Gluten Free, 1.4 Ounce, 12 Count', price: '12.72', discount: "'-1.10'" }),
  newRow({ asin: 'B0LEMON001', name: 'Organic Lemon, One Medium', price: '0.99' }),
  newRow({ asin: 'B0LEMON001', name: 'Organic Lemon, One Medium', price: '0.99' }),
  newRow({ asin: 'B0GONE0001', qty: 0, name: 'Frozen Mango Chunks, 16 Oz Resealable Bag', price: '4.99' }),
  newRow({ asin: 'B0CABLE001', dept: 'Electronics', name: 'USB-C Cable, 6 ft, 2 Pack', price: '9.99' }),
  newRow({ asin: 'B0TEA00001', currency: 'GBP', site: 'Amazon.co.uk', id: '202-0000002-0000002', name: 'Tea Bags, 80 Count', price: '3.00' }),
  newRow({ asin: 'B0KEFIR001', site: 'Amazon', id: '114-0000003-0000003', date: '2025-03-02T12:00:00Z', name: 'Kefir - Unsweetened, 10g Protein, 12 Live Cultures, Plain, 32 oz', price: '3.99' }),
  newRow({ asin: 'B0FEE00001', site: 'Amazon', id: '114-0000003-0000003', date: '2025-03-02T12:00:00Z', name: 'Paper Bag Fee', price: '0.10' }),
].join('\n');

describe('Amazon order history, 2025-on layout', () => {
  it('reads quantity, discounts, and leaves out what was not bought groceries', () => {
    const got = amazonOrders(NEW_CSV);
    expect(got).toMatchObject({ orders: 3, notGrocery: 1, notDelivered: 1, otherCurrency: 1 });
    expect(got.receipts.map((r) => r.date)).toEqual(['2026-11-20', '2025-03-02']);
    expect(got.receipts[0]!.lines).toEqual([
      { code: 'B0EGGS0001', text: 'Store Brand Cage Free Brown Eggs, 18 ct', qty: 2, amount: 8.58, savings: 0 },
      { code: 'B0BARS0001', text: 'Nut Bars, Almond & Coconut, Gluten Free, 16.8 oz', qty: 1, amount: 12.72, savings: 1.1 },
      { code: 'B0LEMON001', text: 'Organic Lemon, 1 ct', qty: 2, amount: 1.98, savings: 0 },
    ]);
    expect(got.receipts[1]!.lines.map((l) => l.text)).toEqual(['Kefir, Unsweetened, 12 Live Cultures, 32 oz']);
    // Everything when asked.
    expect(amazonOrders(NEW_CSV, { groceryOnly: false }).notGrocery).toBe(0);
  });

  it('writes a size the receipt reader reads back the same way', () => {
    for (const line of amazonOrders(NEW_CSV).receipts.flatMap((r) => r.lines)) {
      expect(sizeFromText(line.text)).toBeDefined();
    }
    expect(sizeFromText(shortTitle('Oat Milk, The 0g Sugar One, Dairy-Free, 64 oz.'))).toEqual({ size: 64, unit: 'oz' });
  });

  it('reads the whole pack from a title', () => {
    const cases: [string, { size: number; unit: string } | undefined][] = [
      ['Spring Water, 16.9 oz Plastic Bottles (Pack of 24)', { size: 405.6, unit: 'oz' }],
      ['Microwave Popcorn, Butter Flavor, 3.5 oz, 3 pack', { size: 10.5, unit: 'oz' }],
      ['Bone Broth, Chicken 32oz Cartons, 12-Pack', { size: 384, unit: 'oz' }],
      ['Ramen Spicy 4.23oz x 4 Pack', { size: 16.92, unit: 'oz' }],
      ['Two-Bite Brownies, 11.4 oz (12 ct)', { size: 11.4, unit: 'oz' }],
      ['Cheese Crackers, 60 oz. Box, 2-count 30 oz. Cartons', { size: 60, unit: 'oz' }],
      ['Organic String Cheese (6 Pack), 6 oz', { size: 6, unit: 'oz' }],
      ['Sliced Cheese, 12 ct - 8.0 oz Wrapper', { size: 8, unit: 'oz' }],
      ['Shrimp (26 to 30 Count/Pound), 1 Lb (Frozen)', { size: 1, unit: 'lb' }],
      ['Pasta Bowl, 15g Protein, 6-Bowls', undefined],
      ['Brownie Mix, 18-Ounces', { size: 18, unit: 'oz' }],
      ['Almondmilk, 64, Fl Oz', { size: 64, unit: 'fl oz' }],
      ['Spring Water, 1-gallon plastic jug', { size: 1, unit: 'gal' }],
      ['Large Brown Eggs, 1 dozen', { size: 12, unit: 'ct' }],
      ['Green Tea 100 Tea Bags - 2 pack', { size: 200, unit: 'ct' }],
      ['Sea Salt Flakes, 8.5 oz (240 g)', { size: 8.5, unit: 'oz' }],
      ['Sparkling Water, 500 ml', { size: 0.5, unit: 'l' }],
      ['Organic Cilantro, One Bunch', { size: 1, unit: 'ct' }],
      ['Red Onion', undefined],
    ];
    for (const [title, want] of cases) expect([title, titleSize(title)]).toEqual([title, want]);
  });

  it('reads 5,000 rows quickly', () => {
    const many = [NEW_HEAD, ...Array.from({ length: 5000 }, (_, i) =>
      newRow({ asin: `B0${String(i).padStart(8, '0')}`, id: `113-${i % 900}`, name: `Product ${i}, Something, ${(i % 30) + 1} oz (Pack of 2)`, price: '3.49' }))].join('\n');
    const t = performance.now();
    const got = amazonOrders(many);
    expect(performance.now() - t).toBeLessThan(1500);
    expect(got.receipts.reduce((n, r) => n + r.lines.length, 0)).toBe(5000);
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
