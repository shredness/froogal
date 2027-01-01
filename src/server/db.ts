import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { receiptPrices, type Op } from '../shared/ops.ts';
import type { ReceiptLine } from '../shared/receipts.ts';
import type { PastList } from '../shared/pastlists.ts';
import type { PricedItem } from '../shared/savings.ts';
import { emptyState, type Offer, type State } from '../shared/types.ts';

export const token = () => randomBytes(32).toString('base64url');
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

// Device codes are typed by hand, so no 0/O, 1/I/L or U.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const randomFrom = (chars: string, n: number) => Array.from({ length: n }, () => chars[randomInt(chars.length)]).join('');
export const normalizeCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

const MINUTE = 60_000;
const DAY = 86_400_000;
export const LINK_TTL = 2 * DAY;
export const DEVICE_TTL = 10 * MINUTE;
const SESSION_TTL = 365 * DAY;
const PIN_TRIES = 5;
/** Past prices kept for one item in one price group. */
export const HISTORY_MAX = 50;
/** Past lists sent in one go. */
export const LISTS_PAGE = 20;

export interface Member {
  id: number;
  name: string;
  owner: boolean;
  /** Looks up prices, finalizes and shops. Others only build the list. The owner always is. */
  runner: boolean;
}

/**
 * What a one-use secret allows:
 * setup   - create the first owner (read from the server log)
 * person  - one named person, who also needs the 6-digit code
 * device  - another device for someone already signed in
 * recover - the owner, from the server's command line
 */
type Kind = 'setup' | 'person' | 'device' | 'recover';

interface InviteRow {
  kind: Kind;
  name: string | null;
  member: number | null;
  pin: string | null;
  tries: number;
  runner: number | null;
}

export type Joined = { session: string } | { error: string };

/** A price as it was saved. `by` is empty for prices that predate history. */
export interface PastPrice {
  offer: Offer;
  by: string;
}

// Clipping a coupon is not a new price.
const observation = (o: Offer) => JSON.stringify([o.price, o.size, o.unit, o.sale, o.saleEnd, o.source, o.seen]);

/**
 * Remember a saved price. Another save for the same day and source corrects
 * the last entry, so a typo does not stay in the history.
 */
function record(db: DatabaseSync, item: string, key: string, offer: Offer, by: string) {
  const last = db.prepare('SELECT id, offer FROM prices WHERE item = ? AND price_key = ? ORDER BY id DESC LIMIT 1').get(item, key) as
    | { id: number; offer: string }
    | undefined;
  const before = last && (JSON.parse(last.offer) as Offer);
  if (before && observation(before) === observation(offer)) return;
  if (before && before.seen === offer.seen && before.source === offer.source) {
    db.prepare('UPDATE prices SET offer = ?, by = ? WHERE id = ?').run(JSON.stringify(offer), by, last.id);
    return;
  }
  db.prepare('INSERT INTO prices (item, price_key, offer, by) VALUES (?, ?, ?, ?)').run(item, key, JSON.stringify(offer), by);
  db.prepare(
    'DELETE FROM prices WHERE item = ? AND price_key = ? AND id NOT IN (SELECT id FROM prices WHERE item = ? AND price_key = ? ORDER BY id DESC LIMIT ?)',
  ).run(item, key, item, key, HISTORY_MAX);
}

const EXPIRED = 'That link or code has expired or was already used.';

function migrate(db: DatabaseSync) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (version >= 6) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (version < 2) addSessions(db);
    if (version < 3) addHistory(db);
    if (version < 4) addRoles(db);
    addPurchases(db);
    addLists(db);
    db.exec('PRAGMA user_version = 6');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Every receipt brought in, kept whole for spotting what the family buys again and again. */
function addPurchases(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS purchases (id TEXT PRIMARY KEY, price_key TEXT NOT NULL, date TEXT NOT NULL, lines TEXT NOT NULL, by TEXT NOT NULL)');
}

/** Every finished list, kept whole when the next one is started. */
function addLists(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS lists (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, list TEXT NOT NULL)');
}

/** Everyone already in the family keeps doing everything they could before. */
function addRoles(db: DatabaseSync) {
  const has = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === 'runner');
  if (!has('members')) db.exec('ALTER TABLE members ADD COLUMN runner INTEGER NOT NULL DEFAULT 1');
  if (!has('invites')) db.exec('ALTER TABLE invites ADD COLUMN runner INTEGER');
}

/** Start the history with the prices already saved. */
function addHistory(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS prices (id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL, price_key TEXT NOT NULL, offer TEXT NOT NULL, by TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS prices_item ON prices (item, price_key, id);
  `);
  const row = db.prepare('SELECT state FROM family WHERE id = 1').get() as { state: string } | undefined;
  for (const item of row ? (JSON.parse(row.state) as State).items : []) {
    for (const [key, offer] of Object.entries(item.offers)) record(db, item.id, key, offer, '');
  }
}

function addSessions(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, member INTEGER NOT NULL, seen INTEGER NOT NULL)');
  const old = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'members'").get();
  if (old) {
    // Version 1 kept one session on the member. Carry sign-ins across.
    db.exec(`
      INSERT OR IGNORE INTO sessions (hash, member, seen) SELECT session, id, seen FROM members WHERE session IS NOT NULL;
      DELETE FROM members WHERE session IS NULL AND owner = 0;
      CREATE TABLE members_v2 (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner INTEGER NOT NULL);
      INSERT INTO members_v2 (id, name, owner) SELECT id, name, owner FROM members;
      DROP TABLE members;
      ALTER TABLE members_v2 RENAME TO members;
      DROP TABLE IF EXISTS invites;
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS members (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invites (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT, member INTEGER, pin TEXT, tries INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL);
  `);
}

/** Only hashes of links, codes and session tokens are stored. */
export function openDb(dir: string) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'froogal.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS family (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS applied (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
  `);
  migrate(db);
  db.prepare('INSERT OR IGNORE INTO family (id, rev, state) VALUES (1, 1, ?)').run(JSON.stringify(emptyState()));

  function put(secret: string, kind: Kind, ttl: number, more: { name?: string; member?: number; pin?: string; runner?: boolean } = {}) {
    db.prepare('DELETE FROM invites WHERE expires <= ?').run(Date.now());
    db.prepare('INSERT INTO invites (hash, kind, name, member, pin, runner, expires) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      hash(secret), kind, more.name ?? null, more.member ?? null, more.pin ? hash(more.pin) : null,
      more.runner === undefined ? null : more.runner ? 1 : 0, Date.now() + ttl,
    );
  }

  const find = (secret: string) =>
    db.prepare('SELECT kind, name, member, pin, tries, runner FROM invites WHERE hash = ? AND expires > ?').get(hash(secret), Date.now()) as
      | InviteRow
      | undefined;

  const burn = (secret: string) => db.prepare('DELETE FROM invites WHERE hash = ?').run(hash(secret));

  function startSession(member: number) {
    const session = token();
    db.prepare('INSERT INTO sessions (hash, member, seen) VALUES (?, ?, ?)').run(hash(session), member, Date.now());
    return session;
  }

  const member = (id: number) => {
    const row = db.prepare('SELECT id, name, owner, runner FROM members WHERE id = ?').get(id) as
      | { id: number; name: string; owner: number; runner: number }
      | undefined;
    return row && { id: row.id, name: row.name, owner: !!row.owner, runner: !!row.owner || !!row.runner };
  };

  const nameTaken = (name: string) =>
    (db.prepare('SELECT name FROM members').all() as { name: string }[]).some(
      (m) => m.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
    );

  return {
    close: () => db.close(),
    nameTaken,
    findMember: member,
    hasOwner: () => !!db.prepare('SELECT 1 FROM members WHERE owner = 1').get(),
    owner: () => db.prepare('SELECT id FROM members WHERE owner = 1 ORDER BY id LIMIT 1').get() as { id: number } | undefined,

    /** Only the newest setup link works. */
    setupLink(): string {
      db.exec("DELETE FROM invites WHERE kind = 'setup'");
      const t = token();
      put(t, 'setup', LINK_TTL);
      return t;
    },

    recoveryLink(ownerId: number): string {
      const t = token();
      put(t, 'recover', LINK_TTL, { member: ownerId });
      return t;
    },

    /** A link for one person, plus the code to tell them separately. */
    personInvite(who: { name: string; runner?: boolean } | { member: number }) {
      const t = token();
      const pin = randomFrom('0123456789', 6);
      // A newer invite for the same person replaces the old one.
      if ('member' in who) db.prepare("DELETE FROM invites WHERE kind = 'person' AND member = ?").run(who.member);
      else db.prepare("DELETE FROM invites WHERE kind = 'person' AND name = ?").run(who.name);
      put(t, 'person', LINK_TTL, { ...who, pin });
      return { token: t, pin };
    },

    deviceCode(memberId: number): string {
      db.prepare("DELETE FROM invites WHERE kind = 'device' AND member = ?").run(memberId);
      const code = randomFrom(ALPHABET, 8);
      put(code, 'device', DEVICE_TTL, { member: memberId });
      return code;
    },

    /** Use a link or code once and get a session. */
    join(secret: string, { name = '', pin = '' }): Joined {
      // Typed codes are forgiving about case and dashes; link tokens are exact.
      const asCode = normalizeCode(secret);
      let key = secret;
      let invite = find(key);
      if (!invite && asCode.length === 8) {
        const byCode = find(asCode);
        if (byCode?.kind === 'device') [key, invite] = [asCode, byCode];
      }
      if (!invite) return { error: EXPIRED };

      if (invite.pin && hash(pin) !== invite.pin) {
        if (invite.tries + 1 >= PIN_TRIES) {
          burn(key);
          return { error: 'Too many wrong codes. Ask for a new invite.' };
        }
        db.prepare('UPDATE invites SET tries = tries + 1 WHERE hash = ?').run(hash(key));
        return { error: 'That 6-digit code is not right.' };
      }

      if (invite.member !== null) {
        if (!member(invite.member)) return { error: EXPIRED };
        burn(key);
        return { session: startSession(invite.member) };
      }

      const chosen = invite.name ?? name;
      if (!chosen) return { error: 'Enter your name.' };
      if (nameTaken(chosen)) return { error: `${chosen} is already in the family. Ask for a new device link instead.` };
      burn(key);
      const owner = invite.kind === 'setup' || invite.kind === 'recover';
      const runner = owner || invite.runner !== 0;
      const created = db.prepare('INSERT INTO members (name, owner, runner) VALUES (?, ?, ?)').run(chosen, owner ? 1 : 0, runner ? 1 : 0);
      return { session: startSession(Number(created.lastInsertRowid)) };
    },

    member(session: string): Member | null {
      const row = db.prepare('SELECT member, seen FROM sessions WHERE hash = ?').get(hash(session)) as
        | { member: number; seen: number }
        | undefined;
      if (!row || Date.now() - row.seen > SESSION_TTL) return null;
      if (Date.now() - row.seen > DAY) db.prepare('UPDATE sessions SET seen = ? WHERE hash = ?').run(Date.now(), hash(session));
      return member(row.member) ?? null;
    },

    members(): (Member & { devices: number })[] {
      return (db.prepare(
        'SELECT m.id, m.name, m.owner, m.runner, COUNT(s.hash) AS devices FROM members m LEFT JOIN sessions s ON s.member = m.id GROUP BY m.id ORDER BY m.id',
      ).all() as unknown as { id: number; name: string; owner: number; runner: number; devices: number }[])
        .map((m) => ({ id: m.id, name: m.name, owner: !!m.owner, runner: !!m.owner || !!m.runner, devices: m.devices }));
    },

    /** The owner always stays a runner. */
    setRunner(id: number, runner: boolean) {
      db.prepare('UPDATE members SET runner = ? WHERE id = ? AND owner = 0').run(runner ? 1 : 0, id);
    },

    /** Remove a person, their devices and unused invites. The owner stays. */
    remove(id: number) {
      if (member(id)?.owner !== false) return;
      db.prepare('DELETE FROM sessions WHERE member = ?').run(id);
      db.prepare('DELETE FROM invites WHERE member = ?').run(id);
      db.prepare('DELETE FROM members WHERE id = ?').run(id);
    },

    signOut(session: string) {
      db.prepare('DELETE FROM sessions WHERE hash = ?').run(hash(session));
    },

    signOutOthers(memberId: number, session: string) {
      db.prepare('DELETE FROM sessions WHERE member = ? AND hash <> ?').run(memberId, hash(session));
    },

    read(): { rev: number; state: State } {
      const row = db.prepare('SELECT rev, state FROM family WHERE id = 1').get() as { rev: number; state: string };
      return { rev: row.rev, state: JSON.parse(row.state) as State };
    },

    /** Keep the history in step with an op. Call from inside `apply`. */
    trackPrices(state: State, op: Op, by: string) {
      if (op.type === 'deleteItem') db.prepare('DELETE FROM prices WHERE item = ?').run(op.itemId);
      // A price that was refused, such as one older than the saved one, is not history.
      if (op.type === 'setOffer' && op.offer && state.items.find((i) => i.id === op.itemId)?.offers[op.priceKey] === op.offer) {
        record(db, op.itemId, op.priceKey, op.offer, by);
      }
      if (op.type === 'addReceipt') {
        // The same receipt brought in twice is kept once.
        db.prepare('INSERT OR IGNORE INTO purchases (id, price_key, date, lines, by) VALUES (?, ?, ?, ?, ?)')
          .run(op.receiptId, op.priceKey, op.date, JSON.stringify(op.lines), by);
      }
      for (const { itemId, priceKey } of receiptPrices(state, op)) {
        const offer = state.items.find((i) => i.id === itemId)?.offers[priceKey];
        if (offer) record(db, itemId, priceKey, offer, by);
      }
    },

    /** Keep a finished list. Call from inside `apply`. */
    keepList(list: PastList) {
      db.prepare('INSERT OR IGNORE INTO lists (id, list) VALUES (?, ?)').run(list.id, JSON.stringify(list));
    },

    /** Past lists, newest first. `before` in the answer asks for the next page, and is missing on the last. */
    pastLists(before = Number.MAX_SAFE_INTEGER): { lists: PastList[]; before?: number } {
      const rows = db.prepare('SELECT n, list FROM lists WHERE n < ? ORDER BY n DESC LIMIT ?').all(before, LISTS_PAGE + 1) as unknown as
        { n: number; list: string }[];
      const page = rows.slice(0, LISTS_PAGE);
      return { lists: page.map((r) => JSON.parse(r.list) as PastList), ...(rows.length > LISTS_PAGE ? { before: page.at(-1)!.n } : {}) };
    },

    /** Every receipt brought in, oldest first, for reading what the family buys again and again. */
    allPurchases(): { priceKey: string; date: string; lines: ReceiptLine[] }[] {
      return (db.prepare('SELECT price_key, date, lines FROM purchases ORDER BY date').all() as unknown as
        { price_key: string; date: string; lines: string }[])
        .map((r) => ({ priceKey: r.price_key, date: r.date, lines: JSON.parse(r.lines) as ReceiptLine[] }));
    },

    /** Receipts brought in for one price list, newest first. */
    purchases(priceKey: string): { id: string; date: string; lines: ReceiptLine[] }[] {
      return (db.prepare('SELECT id, date, lines FROM purchases WHERE price_key = ? ORDER BY date DESC').all(priceKey) as unknown as
        { id: string; date: string; lines: string }[])
        .map((r) => ({ id: r.id, date: r.date, lines: JSON.parse(r.lines) as ReceiptLine[] }));
    },

    /** Every saved price of every item, for judging what past trips saved. */
    allPrices(): PricedItem[] {
      return (db.prepare('SELECT item, price_key, offer FROM prices').all() as unknown as { item: string; price_key: string; offer: string }[])
        .map((r) => ({ itemId: r.item, priceKey: r.price_key, offer: JSON.parse(r.offer) as Offer }));
    },

    /** Newest first. */
    priceHistory(item: string, key: string): PastPrice[] {
      return (db.prepare('SELECT offer, by FROM prices WHERE item = ? AND price_key = ? ORDER BY id DESC').all(item, key) as unknown as
        { offer: string; by: string }[])
        .map((r) => ({ offer: JSON.parse(r.offer) as Offer, by: r.by }));
    },

    /** Run `change` on the state, skipping op ids already applied. */
    apply<T extends { id: string }>(ops: T[], change: (state: State, op: T) => void, maxBytes: number) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = this.read();
        const seen = db.prepare('INSERT OR IGNORE INTO applied (id, at) VALUES (?, ?)');
        let changed = false;
        for (const op of ops) {
          if (!seen.run(op.id, Date.now()).changes) continue;
          change(current.state, op);
          changed = true;
        }
        if (changed) {
          const json = JSON.stringify(current.state);
          if (json.length > maxBytes) throw new RangeError('state too large');
          current.rev++;
          db.prepare('UPDATE family SET rev = ?, state = ? WHERE id = 1').run(current.rev, json);
          db.prepare('DELETE FROM applied WHERE at < ?').run(Date.now() - 60 * DAY);
        }
        db.exec('COMMIT');
        return current;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

export type Db = ReturnType<typeof openDb>;
