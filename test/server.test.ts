import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.ts';
import { openDb } from '../src/server/db.ts';

const dir = mkdtempSync(join(tmpdir(), 'froogal-test-'));
const web = join(dir, 'web');
const db = openDb(join(dir, 'data'));
let base = '';
let server: ReturnType<typeof createApp>;

beforeAll(async () => {
  (await import('node:fs')).mkdirSync(web);
  writeFileSync(join(web, 'index.html'), '<p>app</p>');
  writeFileSync(join(dir, 'secret.txt'), 'secret');
  server = createApp({ db, webRoot: web, publicUrl: 'http://froogal.test' });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

let ip = 0;
function post(path: string, body: unknown, cookie = '', headers: Record<string, string> = {}) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-Forwarded-For': `10.0.0.${ip}`, ...headers },
    body: JSON.stringify(body),
  });
}
async function join_(token: string, more: { name?: string; pin?: string } = {}) {
  const res = await post('/api/join', { token, ...more });
  const body = (await res.json()) as { error?: string };
  return { status: res.status, error: body.error, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const tokenIn = (url: string) => url.split('=')[1]!;
const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;
const wrong = (pin: string) => (pin === '000000' ? '111111' : '000000');

describe('server', () => {
  let owner = '';
  let guest = '';
  let guestPhone = '';

  it('refuses data without a session', async () => {
    expect((await post('/api/sync', {})).status).toBe(401);
    expect((await post('/api/invite', {}, 'froogal=made-up')).status).toBe(401);
    expect((await post('/api/device', {})).status).toBe(401);
  });

  it('lets the setup link be used once', async () => {
    const t = db.setupLink();
    const first = await join_(t, { name: 'Owner' });
    expect(first.status).toBe(200);
    owner = first.cookie;
    expect((await join_(t, { name: 'Intruder' })).status).toBe(403);
  });

  it('names the person and needs their code', async () => {
    const { url, pin } = await json(post('/api/invite', { name: 'Guest' }, owner));
    expect(url).toMatch(/^http:\/\/froogal\.test\/#invite=/);
    ip = 1;
    expect((await join_(tokenIn(url))).status).toBe(403);
    expect((await join_(tokenIn(url), { pin: wrong(pin) })).status).toBe(403);
    // The joiner cannot choose a different name.
    const joined = await join_(tokenIn(url), { pin, name: 'Someone else' });
    expect(joined.status).toBe(200);
    guest = joined.cookie;
    expect(db.members().map((m) => m.name)).toEqual(['Owner', 'Guest']);
  });

  it('destroys an invite after five wrong codes', async () => {
    const { url, pin } = await json(post('/api/invite', { name: 'Target' }, owner));
    ip = 2;
    for (let i = 0; i < 5; i++) await join_(tokenIn(url), { pin: wrong(pin) });
    expect((await join_(tokenIn(url), { pin })).status).toBe(403);
  });

  it('will not create the same person twice', async () => {
    expect((await post('/api/invite', { name: 'guest' }, owner)).status).toBe(409);
  });

  it('lets only the owner invite and remove', async () => {
    expect((await post('/api/invite', { name: 'Friend' }, guest)).status).toBe(403);
    expect((await post('/api/remove', { id: 1 }, guest)).status).toBe(403);
  });

  it('adds a second device to the same person with a typed code', async () => {
    const { code } = await json(post('/api/device', {}, guest));
    ip = 3;
    const typed = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
    const second = await join_(typed);
    expect(second.status).toBe(200);
    guestPhone = second.cookie;
    expect((await join_(code)).status).toBe(403);
    expect(db.members().map((m) => [m.name, m.devices])).toEqual([['Owner', 1], ['Guest', 2]]);
    expect((await json(post('/api/sync', {}, guestPhone))).me.name).toBe('Guest');
  });

  it('signs out other devices but keeps this one', async () => {
    await post('/api/signout-others', {}, guestPhone);
    expect((await post('/api/sync', {}, guest)).status).toBe(401);
    expect((await post('/api/sync', {}, guestPhone)).status).toBe(200);
    guest = guestPhone;
  });

  it('shares changes and applies each op once', async () => {
    const op = { id: 'op1', type: 'addLine', listId: 'list-1', lineId: 'a', text: 'milk', qty: 1, date: '2026-12-05' };
    await post('/api/sync', { ops: [op, { id: 'junk', type: 'nope' }] }, owner);
    await post('/api/sync', { ops: [op] }, owner);
    const snap = (await (await post('/api/sync', {}, guest)).json()) as any;
    expect(snap.state.list.lines).toHaveLength(1);
    expect(snap.state.list.lines[0].addedBy).toBe('Owner');
    expect(snap.members.map((m: any) => m.name)).toEqual(['Owner', 'Guest']);
  });

  it('lets a coordinator build the list but not change prices or finalize', async () => {
    const me = (await json(post('/api/sync', {}, guest))).me;
    expect(me.runner).toBe(false);
    const ops = [
      { id: 'c1', type: 'addLine', listId: 'list-1', lineId: 'b', text: 'eggs', qty: 1, date: '2026-12-05' },
      { id: 'c2', type: 'setReady', listId: 'list-1', ready: true },
      { id: 'c3', type: 'setStores', stores: [] },
      { id: 'c4', type: 'finalize', listId: 'list-1', date: '2026-12-05' },
    ];
    const snap = await json(post('/api/sync', { ops }, guest));
    // Every op is acknowledged so the phone's queue empties, but only allowed ones apply.
    expect(snap.done).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(snap.state.list.lines.map((l: any) => l.text)).toEqual(['milk', 'eggs']);
    expect(snap.state.list.ready.by).toBe('Guest');
    expect(snap.state.list.status).toBe('open');
  });

  it('lets only the owner change roles, and never the owner\'s own', async () => {
    const guestId = db.members().find((m) => m.name === 'Guest')!.id;
    expect((await post('/api/role', { id: guestId, runner: true }, guest)).status).toBe(403);
    expect((await post('/api/role', { id: 1, runner: false }, owner)).status).toBe(200);
    expect(db.members()[0]!.runner).toBe(true);
    const snap = await json(post('/api/role', { id: guestId, runner: true }, owner));
    expect(snap.members.find((m: any) => m.name === 'Guest').runner).toBe(true);
    await post('/api/role', { id: guestId, runner: false }, owner);
  });

  it('makes a runner when the invite says so', async () => {
    const { url, pin } = await json(post('/api/invite', { name: 'Shopper', runner: true }, owner));
    ip = 4;
    const joined = await join_(tokenIn(url), { pin });
    expect((await json(post('/api/sync', {}, joined.cookie))).me.runner).toBe(true);
  });

  it('keeps a history of prices', async () => {
    const item = { id: 'tea', brand: '', product: 'tea', variant: '', aliases: '', perishable: false, genericOk: true };
    const offer = (price: number, seen: string, more = {}) => ({ price, size: 8, unit: 'oz', source: 'shelf', seen, ...more });
    const set = (id: string, value: unknown) => ({ id, type: 'setOffer', itemId: 'tea', priceKey: 'market', offer: value });
    const history = async () => (await json(post('/api/history', { itemId: 'tea', priceKey: 'market' }, owner))).prices;

    await post('/api/sync', { ops: [
      { id: 'h0', type: 'putItem', item },
      set('h1', offer(4, '2026-11-01')),
      set('h2', offer(55, '2026-12-01')),
      set('h3', offer(5, '2026-12-01')), // same day: corrects the typo
      set('h4', offer(5, '2026-12-01', { clipped: true })),
      set('h5', null),
    ] }, owner);
    expect((await history()).map((p: any) => [p.offer.price, p.offer.seen, p.by])).toEqual([
      [5, '2026-12-01', 'Owner'],
      [4, '2026-11-01', 'Owner'],
    ]);
    expect((await post('/api/history', { itemId: 'tea', priceKey: 'market' })).status).toBe(401);

    await post('/api/sync', { ops: [{ id: 'h6', type: 'deleteItem', itemId: 'tea' }] }, owner);
    expect(await history()).toEqual([]);
  });

  it('works out savings from receipts and saved prices, for members only', async () => {
    const line = (code: string, amount: number) => ({ code, text: code, qty: 1, amount, savings: 0 });
    await post('/api/sync', { ops: [
      { id: 'sx', type: 'setStores', stores: ['market', 'corner'].map((id) => ({ id, name: id, chain: id, address: '', priceKey: id })) },
      { id: 's0', type: 'putItem', item: { id: 'jam', brand: '', product: 'jam', variant: '', aliases: '', perishable: false, genericOk: true } },
      { id: 's1', type: 'addReceipt', receiptId: 'r1', priceKey: 'market', date: '2026-12-01', lines: [line('JAM 10OZ', 5)] },
      { id: 's2', type: 'linkCode', priceKey: 'market', code: 'JAM 10OZ', link: { itemId: 'jam', size: 10, unit: 'oz' } },
      { id: 's3', type: 'addReceipt', receiptId: 'r2', priceKey: 'corner', date: '2026-12-20', lines: [line('JAM', 3)] },
      { id: 's4', type: 'linkCode', priceKey: 'corner', code: 'JAM', link: { itemId: 'jam', size: 10, unit: 'oz' } },
    ] }, owner);
    const { trips } = await json(post('/api/savings', {}, owner));
    expect(trips.map((t: any) => [t.from, t.best, t.saved])).toEqual([['2026-12-20', 'corner', 0], ['2026-12-01', 'corner', -2]]);
    expect((await post('/api/savings', {})).status).toBe(401);
    await post('/api/sync', { ops: [{ id: 's5', type: 'setStores', stores: [] }] }, owner);
  });

  it('cuts off a removed phone', async () => {
    await post('/api/remove', { id: 2 }, owner);
    expect((await post('/api/sync', {}, guest)).status).toBe(401);
  });

  it('rejects other origins and non-JSON posts', async () => {
    expect((await post('/api/sync', {}, owner, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post('/api/sync', {}, owner, { 'Content-Type': 'text/plain' })).status).toBe(415);
  });

  it('serves the app but nothing outside it', async () => {
    expect(await (await fetch(base + '/')).text()).toBe('<p>app</p>');
    for (const path of ['/%2e%2e%2fsecret.txt', '/..%5csecret.txt', '/%2e%2e/secret.txt']) {
      expect((await fetch(base + path)).status).toBe(404);
    }
    expect((await fetch(base + '/%zz')).status).toBe(400);
  });

  it('slows down invite guessing', async () => {
    ip = 99;
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await join_('guess')).status);
    expect(codes.at(-1)).toBe(429);
  });
});
