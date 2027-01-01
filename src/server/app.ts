import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { applyOp, isOp, type Op } from '../shared/ops.ts';
import { pastList } from '../shared/pastlists.ts';
import { allowed } from '../shared/roles.ts';
import { savings } from '../shared/savings.ts';
import type { Db, Member } from './db.ts';

export interface Config {
  db: Db;
  webRoot: string;
  /** Public origin, e.g. https://froogal.example.com */
  publicUrl: string;
}

const MAX_BODY = 512 * 1024;
const MAX_STATE = 2 * 1024 * 1024;
const MAX_OPS = 200;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

// 'wasm-unsafe-eval' lets the bundled photo and barcode readers run. It allows no other script.
const HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://nominatim.openstreetmap.org https://prices.openfoodfacts.org; " +
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  // OpenStreetMap's usage policy asks for a referrer; send the origin only.
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  // The camera reads barcodes, only while the person has the scanner open.
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Fixed-window limit per key. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  return (key: string) => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    let hit = hits.get(key);
    if (!hit || hit.until < now) hits.set(key, (hit = { n: 0, until: now + windowMs }));
    return ++hit.n <= max;
  };
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'JSON only');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Too large');
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof value === 'object' && value !== null) return value as Record<string, unknown>;
  } catch {}
  throw new HttpError(400, 'Bad request');
}

export function createApp({ db, webRoot, publicUrl }: Config) {
  const origin = new URL(publicUrl).origin;
  const secure = origin.startsWith('https:');
  const cookieName = secure ? '__Host-froogal' : 'froogal';
  const cookie = (value: string, maxAge: number) =>
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  const joinLimit = limiter(10, 10 * 60_000);
  const joinLimitAll = limiter(100, 10 * 60_000);
  const apiLimit = limiter(600, 60_000);

  // SWAG appends the real client address last; earlier entries can be forged.
  const client = (req: IncomingMessage) =>
    String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim() || req.socket.remoteAddress || '?';

  const session = (req: IncomingMessage) =>
    req.headers.cookie?.split(';').map((c) => c.trim().split('=')).find(([k]) => k === cookieName)?.[1];

  const requireMember = (req: IncomingMessage): Member => {
    const s = session(req);
    const member = s ? db.member(s) : null;
    if (!member) throw new HttpError(401, 'Not signed in');
    return member;
  };

  const snapshot = (member: Member, current = db.read()) => ({
    rev: current.rev,
    state: current.state,
    me: member,
    members: db.members(),
  });

  async function api(req: IncomingMessage, res: ServerResponse, path: string) {
    if (!apiLimit(client(req))) throw new HttpError(429, 'Slow down');
    if (req.method !== 'POST') throw new HttpError(405, 'POST only');
    if (req.headers.origin && req.headers.origin !== origin) throw new HttpError(403, 'Wrong origin');
    const body = await readJson(req);

    if (path === '/api/join') {
      if (!joinLimit(client(req)) || !joinLimitAll('all')) throw new HttpError(429, 'Too many tries. Wait ten minutes.');
      const text = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 100) : '');
      const secret = text(body.token);
      if (!secret) throw new HttpError(400, 'A link or code is needed');
      const joined = db.join(secret, { name: text(body.name).slice(0, 40), pin: text(body.pin).replace(/\D/g, '') });
      if ('error' in joined) throw new HttpError(403, joined.error);
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookie(joined.session, 365 * 86400) });
    }

    const member = requireMember(req);

    if (path === '/api/sync') {
      const ops = body.ops ?? [];
      if (!Array.isArray(ops) || ops.length > MAX_OPS) throw new HttpError(400, 'Bad ops');
      // Invalid ops are acknowledged and dropped so one cannot block a phone's queue.
      // So are ops this person's role does not allow.
      const valid = (ops.filter(isOp) as Op[]).filter((op) => allowed(member, op));
      const at = new Date().toISOString();
      let current;
      try {
        current = db.apply(valid, (state, op) => {
          // Starting a new list is the last time the finished one is seen whole.
          const past = op.type === 'newList' ? pastList(state, at) : null;
          applyOp(state, op, { by: member.name, at });
          db.trackPrices(state, op, member.name);
          if (past && state.list.id !== past.id) db.keepList(past);
        }, MAX_STATE);
      } catch (e) {
        if (e instanceof RangeError) throw new HttpError(413, 'The family data is full');
        throw e;
      }
      const done = ops.map((o) => (o as { id?: unknown })?.id).filter((i) => typeof i === 'string');
      return send(res, 200, { ...snapshot(member, current), done });
    }

    if (path === '/api/history') {
      const { itemId, priceKey } = body;
      if (typeof itemId !== 'string' || typeof priceKey !== 'string') throw new HttpError(400, 'Bad request');
      return send(res, 200, { prices: db.priceHistory(itemId, priceKey) });
    }

    if (path === '/api/purchases') return send(res, 200, { purchases: db.allPurchases() });

    if (path === '/api/lists') {
      if (body.before !== undefined && !Number.isSafeInteger(body.before)) throw new HttpError(400, 'Bad request');
      return send(res, 200, db.pastLists(body.before as number | undefined));
    }

    if (path === '/api/savings') return send(res, 200, { trips: savings(db.read().state, db.allPurchases(), db.allPrices()) });

    if (path === '/api/invite') {
      if (!member.owner) throw new HttpError(403, 'Only the owner can invite');
      let invite;
      if (Number.isInteger(body.memberId)) {
        if (!db.findMember(body.memberId as number)) throw new HttpError(404, 'No such person');
        invite = db.personInvite({ member: body.memberId as number });
      } else {
        const name = typeof body.name === 'string' ? body.name.trim().slice(0, 40) : '';
        if (!name) throw new HttpError(400, 'Who is it for?');
        if (db.nameTaken(name)) throw new HttpError(409, `${name} is already in the family. Use "New device link" next to their name.`);
        invite = db.personInvite({ name, runner: body.runner === true });
      }
      return send(res, 200, { url: `${origin}/#invite=${invite.token}`, pin: invite.pin });
    }
    // Anyone signed in may add a device of their own.
    if (path === '/api/device') return send(res, 200, { code: db.deviceCode(member.id) });
    if (path === '/api/remove') {
      if (!member.owner) throw new HttpError(403, 'Only the owner can remove people');
      if (!Number.isInteger(body.id)) throw new HttpError(400, 'Bad id');
      db.remove(body.id as number);
      return send(res, 200, snapshot(member));
    }
    if (path === '/api/role') {
      if (!member.owner) throw new HttpError(403, 'Only the owner can change roles');
      if (!Number.isInteger(body.id) || typeof body.runner !== 'boolean') throw new HttpError(400, 'Bad request');
      db.setRunner(body.id as number, body.runner);
      return send(res, 200, snapshot(member));
    }
    if (path === '/api/signout-others') {
      db.signOutOthers(member.id, session(req)!);
      return send(res, 200, snapshot(member));
    }
    if (path === '/api/signout') {
      db.signOut(session(req)!);
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
    }
    throw new HttpError(404, 'Not found');
  }

  function file(req: IncomingMessage, res: ServerResponse, path: string) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'GET only');
    const root = normalize(webRoot + sep);
    let target = normalize(join(root, path === '/' ? 'index.html' : path));
    if (!target.startsWith(root)) throw new HttpError(404, 'Not found');
    if (!existsSync(target) || !statSync(target).isFile()) throw new HttpError(404, 'Not found');
    res.writeHead(200, {
      'Content-Type': TYPES[extname(target)] ?? 'application/octet-stream',
      'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(target).pipe(res);
  }

  return createServer(async (req, res) => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      if (path === '/healthz') return send(res, 200, { ok: true });
      if (path.startsWith('/api/')) await api(req, res, path);
      else file(req, res, path);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (e instanceof URIError) return send(res, 400, { error: 'Bad request' });
      console.error(e);
      if (!res.headersSent) send(res, 500, { error: 'Server error' });
    }
  });
}
