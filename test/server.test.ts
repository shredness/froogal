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
async function join_(invite: string, name: string) {
  const res = await post('/api/join', { token: invite, name });
  return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}

describe('server', () => {
  let owner = '';
  let guest = '';

  it('refuses data without a session', async () => {
    expect((await post('/api/sync', {})).status).toBe(401);
    expect((await post('/api/invite', {}, 'froogal=made-up')).status).toBe(401);
  });

  it('lets an invite be used once', async () => {
    const token = db.invite(true);
    const first = await join_(token, 'Owner');
    expect(first.status).toBe(200);
    owner = first.cookie;
    expect((await join_(token, 'Intruder')).status).toBe(403);
  });

  it('lets only the owner invite and remove', async () => {
    const { url } = (await (await post('/api/invite', {}, owner)).json()) as { url: string };
    expect(url).toMatch(/^http:\/\/froogal\.test\/#invite=/);
    guest = (await join_(url.split('=')[1]!, 'Guest')).cookie;
    expect((await post('/api/invite', {}, guest)).status).toBe(403);
    expect((await post('/api/revoke', { id: 1 }, guest)).status).toBe(403);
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

  it('cuts off a removed phone', async () => {
    await post('/api/revoke', { id: 2 }, owner);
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
    for (let i = 0; i < 12; i++) codes.push((await join_('guess', 'x')).status);
    expect(codes.at(-1)).toBe(429);
  });
});
