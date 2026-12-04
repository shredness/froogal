import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { emptyState, type State } from '../shared/types.ts';

export const token = () => randomBytes(32).toString('base64url');
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

const DAY = 86_400_000;
export const INVITE_TTL = 2 * DAY;
const SESSION_TTL = 365 * DAY;

export interface Member {
  id: number;
  name: string;
  owner: boolean;
}

/** Only hashes of invite and session tokens are stored. */
export function openDb(dir: string) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'froogal.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS family (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS members (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner INTEGER NOT NULL, session TEXT UNIQUE, seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invites (hash TEXT PRIMARY KEY, owner INTEGER NOT NULL, member INTEGER, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS applied (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
  `);
  db.prepare('INSERT OR IGNORE INTO family (id, rev, state) VALUES (1, 1, ?)').run(JSON.stringify(emptyState()));

  const invite = (owner: boolean, member: number | null = null) => {
    const t = token();
    db.prepare('INSERT INTO invites (hash, owner, member, expires) VALUES (?, ?, ?, ?)').run(
      hash(t), owner ? 1 : 0, member, Date.now() + INVITE_TTL,
    );
    return t;
  };

  return {
    invite,
    close: () => db.close(),

    hasOwner: () => !!db.prepare('SELECT 1 FROM members WHERE owner = 1').get(),

    /** Drop unused invites so only the newest setup link works. */
    clearOwnerInvites: () => db.exec('DELETE FROM invites WHERE owner = 1'),

    owner(): { id: number } | undefined {
      return db.prepare('SELECT id FROM members WHERE owner = 1 ORDER BY id LIMIT 1').get() as { id: number } | undefined;
    },

    /** Use an invite once. Returns a new session token, or null. */
    join(inviteToken: string, name: string): string | null {
      const row = db.prepare('DELETE FROM invites WHERE hash = ? AND expires > ? RETURNING owner, member')
        .get(hash(inviteToken), Date.now()) as { owner: number; member: number | null } | undefined;
      if (!row) return null;
      const session = token();
      if (row.member !== null) {
        // Recovery link: the existing member gets a new session.
        db.prepare('UPDATE members SET session = ?, seen = ? WHERE id = ?').run(hash(session), Date.now(), row.member);
      } else {
        db.prepare('INSERT INTO members (name, owner, session, seen) VALUES (?, ?, ?, ?)')
          .run(name, row.owner, hash(session), Date.now());
      }
      return session;
    },

    member(session: string): Member | null {
      const row = db.prepare('SELECT id, name, owner, seen FROM members WHERE session = ?').get(hash(session)) as
        | { id: number; name: string; owner: number; seen: number }
        | undefined;
      if (!row || Date.now() - row.seen > SESSION_TTL) return null;
      if (Date.now() - row.seen > DAY) db.prepare('UPDATE members SET seen = ? WHERE id = ?').run(Date.now(), row.id);
      return { id: row.id, name: row.name, owner: !!row.owner };
    },

    members(): Member[] {
      return (db.prepare('SELECT id, name, owner FROM members WHERE session IS NOT NULL ORDER BY id').all() as unknown as
        { id: number; name: string; owner: number }[]).map((m) => ({ id: m.id, name: m.name, owner: !!m.owner }));
    },

    /** Sign a member's phone out. Owners cannot be removed this way. */
    revoke(id: number) {
      db.prepare('UPDATE members SET session = NULL WHERE id = ? AND owner = 0').run(id);
    },

    signOut(id: number) {
      db.prepare('UPDATE members SET session = NULL WHERE id = ?').run(id);
    },

    read(): { rev: number; state: State } {
      const row = db.prepare('SELECT rev, state FROM family WHERE id = 1').get() as { rev: number; state: string };
      return { rev: row.rev, state: JSON.parse(row.state) as State };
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
