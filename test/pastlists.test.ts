import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.ts';
import { LISTS_PAGE, openDb } from '../src/server/db.ts';
import { applyOp, isOp, type Action, type Op } from '../src/shared/ops.ts';
import { addAgain, pastList, waiting, type PastList } from '../src/shared/pastlists.ts';
import { emptyState, type State } from '../src/shared/types.ts';

const date = '2027-01-01';
const at = '2027-01-01T18:00:00.000Z';
let n = 0;
const run = (s: State, ...actions: Action[]) => {
  for (const a of actions) {
    const op = { ...a, id: `op${n++}` } as Op;
    expect(isOp(op)).toBe(true);
    applyOp(s, op, { by: 'Sam', at });
  }
};
const shop = (listId: string, ...texts: string[]): Action[] => [
  ...texts.map((text, i) => ({ type: 'addLine' as const, listId, lineId: `${listId}-${i}`, text, qty: 1, date })),
  { type: 'finalize', listId, date },
  { type: 'tick', listId, lineId: `${listId}-0`, done: true },
  { type: 'finish', listId },
];

describe('past lists', () => {
  it('keeps a list only once it is finished, with the store names of the day', () => {
    const s = emptyState();
    s.stores = [{ id: 'm', name: 'Market', chain: 'Market', address: '', priceKey: 'm' }];
    s.items = [{ id: 'milk', brand: '', product: 'milk', variant: '', aliases: '', perishable: true, genericOk: true,
      offers: { m: { price: 4, size: 1, unit: 'gal', source: 'shelf', seen: date } } }];
    expect(pastList(s, at)).toBeNull();
    run(s, ...shop('list-1', 'milk', 'eggs'));
    expect(pastList(s, 'later')).toMatchObject({ id: 'list-1', finished: at, stores: { m: 'Market' }, lines: [{ text: 'milk', done: { by: 'Sam' } }] });
    run(s, { type: 'reopen', listId: 'list-1' });
    expect(s.list.finished).toBeUndefined();
    expect(pastList(s, at)).toBeNull();
  });

  it('adds past lines again once each, to this list while open and next week after', () => {
    const s = emptyState();
    s.items = [{ id: 'fage', brand: 'Fage', product: 'yogurt', variant: '', aliases: '', perishable: true, genericOk: true, offers: {} }];
    const line = (text: string, itemId?: string) => ({ id: text, text, qty: 2, addedBy: 'Sam', ...(itemId ? { itemId } : {}) });
    const past = [line('Yogurt', 'fage'), line('yogurt'), line('tea', 'deleted-item'), line('eggs')];
    run(s, { type: 'addLine', listId: 'list-1', lineId: 'e', text: 'Eggs', qty: 1, date });
    let i = 0;
    const id = () => `new${i++}`;
    run(s, ...addAgain(s, past, date, id));
    expect(s.list.lines.map((l) => [l.text, l.qty, l.itemId])).toEqual([['Eggs', 1, undefined], ['Yogurt', 2, 'fage'], ['tea', 2, undefined]]);
    expect(addAgain(s, past, date, id)).toEqual([]);

    run(s, { type: 'finalize', listId: 'list-1', date }, { type: 'tick', listId: 'list-1', lineId: 'e', done: true });
    expect(waiting(s, past[3]!)).toBe(false);
    run(s, ...addAgain(s, past, date, id));
    expect(s.next?.map((l) => l.text)).toEqual(['eggs']);
  });
});

describe('past lists on the server', () => {
  const dir = mkdtempSync(join(tmpdir(), 'froogal-lists-'));
  const db = openDb(dir);
  const server = createApp({ db, webRoot: dir, publicUrl: 'http://froogal.test' });
  let base = '';
  let cookie = '';
  const post = (path: string, body: unknown, who = cookie) =>
    fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: who }, body: JSON.stringify(body) });
  const send = (...actions: Action[]) => post('/api/sync', { ops: actions.map((a) => ({ ...a, id: `s${n++}` })) });
  const lists = async (body = {}) => (await (await post('/api/lists', body)).json()) as { lists: PastList[]; before?: number };

  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const joined = db.join(db.setupLink(), { name: 'Owner' });
    cookie = `froogal=${'session' in joined ? joined.session : ''}`;
  });
  afterAll(() => {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('needs a session and a sound page mark', async () => {
    expect((await post('/api/lists', {}, '')).status).toBe(401);
    expect((await post('/api/lists', { before: 'x' })).status).toBe(400);
  });

  it('keeps each finished list once, newest first, a page at a time', async () => {
    const total = LISTS_PAGE + 2;
    for (let i = 1; i <= total; i++) {
      await send(...shop(`list-${i}`, `thing ${i}`), { type: 'newList', listId: `list-${i}`, newId: `list-${i + 1}` });
    }
    // A second phone starting the same new list changes nothing.
    await send({ type: 'newList', listId: 'list-1', newId: 'other' });
    // Nor does starting one before shopping is done.
    await send({ type: 'newList', listId: `list-${total + 1}`, newId: 'other' });
    const first = await lists();
    expect(first.lists).toHaveLength(LISTS_PAGE);
    expect(first.lists[0]).toMatchObject({ id: `list-${total}`, lines: [{ text: `thing ${total}` }] });
    const rest = await lists({ before: first.before });
    expect(rest.lists.map((l) => l.id)).toEqual(['list-2', 'list-1']);
    expect(rest.before).toBeUndefined();
  });
});
