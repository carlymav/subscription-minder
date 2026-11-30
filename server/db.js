import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash  TEXT NOT NULL,
  name           TEXT NOT NULL DEFAULT '',
  timezone       TEXT NOT NULL DEFAULT 'UTC',
  notify_hour    INTEGER NOT NULL DEFAULT 9,
  email_enabled  INTEGER NOT NULL DEFAULT 1,
  push_enabled   INTEGER NOT NULL DEFAULT 1,
  notify_email   TEXT,
  last_run_date  TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  category     TEXT NOT NULL DEFAULT 'other',
  kind         TEXT NOT NULL DEFAULT 'renewal' CHECK (kind IN ('renewal','expiry')),
  domain       TEXT,
  logo_url     TEXT,
  cost         REAL,
  currency     TEXT NOT NULL DEFAULT 'USD',
  cycle_unit   TEXT CHECK (cycle_unit IN ('day','week','month','year') OR cycle_unit IS NULL),
  cycle_count  INTEGER NOT NULL DEFAULT 1,
  due_date     TEXT NOT NULL,
  anchor_day   INTEGER,
  auto_renew   INTEGER NOT NULL DEFAULT 1,
  reference    TEXT,
  notes        TEXT,
  archived     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS items_user ON items(user_id, archived);

CREATE TABLE IF NOT EXISTS reminder_rules (
  id           INTEGER PRIMARY KEY,
  item_id      INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  lead_days    INTEGER NOT NULL,
  repeat_days  INTEGER NOT NULL DEFAULT 0,
  push         INTEGER NOT NULL DEFAULT 1,
  email        INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS rules_item ON reminder_rules(item_id);

-- One row per (rule, occurrence): when we last reminded about that due date.
CREATE TABLE IF NOT EXISTS reminder_log (
  rule_id   INTEGER NOT NULL REFERENCES reminder_rules(id) ON DELETE CASCADE,
  due_date  TEXT NOT NULL,
  sent_on   TEXT NOT NULL,
  PRIMARY KEY (rule_id, due_date)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  user_agent  TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Logo cache. data IS NULL means "looked, found nothing" (negative cache).
CREATE TABLE IF NOT EXISTS logos (
  domain        TEXT PRIMARY KEY,
  content_type  TEXT,
  data          BLOB,
  source        TEXT,
  fetched_at    INTEGER NOT NULL
);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

export function getSetting(db, key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
}

export function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

/** Run fn inside a transaction. */
export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
