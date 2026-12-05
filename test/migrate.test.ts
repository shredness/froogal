import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/server/db.ts';

describe('upgrading a version 1 database', () => {
  it('keeps people signed in and keeps the family data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'froogal-v1-'));
    const hash = (t: string) => createHash('sha256').update(t).digest('hex');
    // The schema as first released.
    const old = new DatabaseSync(join(dir, 'froogal.db'));
    old.exec(`
      CREATE TABLE family (id INTEGER PRIMARY KEY CHECK (id = 1), rev INTEGER NOT NULL, state TEXT NOT NULL);
      CREATE TABLE members (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner INTEGER NOT NULL, session TEXT UNIQUE, seen INTEGER NOT NULL);
      CREATE TABLE invites (hash TEXT PRIMARY KEY, owner INTEGER NOT NULL, member INTEGER, expires INTEGER NOT NULL);
      CREATE TABLE applied (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
      INSERT INTO family VALUES (1, 7, '{"stores":[],"items":[{"id":"tea","offers":{"market":{"price":4,"source":"shelf","seen":"2026-01-02"}}}],"list":{"id":"kept","status":"open","lines":[]},"maxStops":null}');
    `);
    const add = old.prepare('INSERT INTO members (name, owner, session, seen) VALUES (?, ?, ?, ?)');
    add.run('Owner', 1, hash('owner-session'), Date.now());
    add.run('Removed', 0, null, Date.now());
    old.close();

    for (let opens = 0; opens < 2; opens++) {
      const db = openDb(dir);
      expect(db.member('owner-session')).toMatchObject({ name: 'Owner', owner: true });
      expect(db.members().map((m) => [m.name, m.devices])).toEqual([['Owner', 1]]);
      expect(db.read()).toMatchObject({ rev: 7, state: { list: { id: 'kept' } } });
      expect(db.priceHistory('tea', 'market')).toMatchObject([{ offer: { price: 4 }, by: '' }]);
      db.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps everyone already in a version 3 family able to do everything', () => {
    const dir = mkdtempSync(join(tmpdir(), 'froogal-v3-'));
    const old = new DatabaseSync(join(dir, 'froogal.db'));
    old.exec(`
      CREATE TABLE members (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, owner INTEGER NOT NULL);
      CREATE TABLE invites (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT, member INTEGER, pin TEXT, tries INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL);
      CREATE TABLE sessions (hash TEXT PRIMARY KEY, member INTEGER NOT NULL, seen INTEGER NOT NULL);
      CREATE TABLE prices (id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT NOT NULL, price_key TEXT NOT NULL, offer TEXT NOT NULL, by TEXT NOT NULL);
      INSERT INTO members (name, owner) VALUES ('Owner', 1), ('Kid', 0);
      PRAGMA user_version = 3;
    `);
    old.close();
    const db = openDb(dir);
    expect(db.members().map((m) => [m.name, m.runner])).toEqual([['Owner', true], ['Kid', true]]);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
