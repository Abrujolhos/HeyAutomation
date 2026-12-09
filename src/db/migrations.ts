import type { Db } from './db.js';

const V1 = `
CREATE TABLE automation_state (
  id TEXT PRIMARY KEY,
  paused INTEGER NOT NULL DEFAULT 0,
  paused_until TEXT,
  pause_reason TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_success_at TEXT
);
CREATE TABLE config_values (
  automation_id TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TABLE config_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  automation_id TEXT NOT NULL,
  json TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  parent_run_id TEXT,
  scheduled_for TEXT,
  not_before TEXT,
  queued_at TEXT,
  started_at TEXT,
  finished_at TEXT,
  exit_code INTEGER,
  error TEXT,
  since TEXT,
  mode TEXT,
  log_path TEXT
);
CREATE INDEX idx_runs_automation ON runs(automation_id, queued_at);
CREATE INDEX idx_runs_status ON runs(status);
CREATE TABLE run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT
);
CREATE INDEX idx_run_events_run ON run_events(run_id);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE users (id TEXT PRIMARY KEY, password_hash TEXT NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, expires_at TEXT NOT NULL);
CREATE TABLE tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  hash TEXT NOT NULL,
  scopes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
`;

/** Pid do processo da execução e o seu instante de criação (para matar órfãos sem apanhar um pid reciclado). */
const V2 = `
ALTER TABLE runs ADD COLUMN pid INTEGER;
ALTER TABLE runs ADD COLUMN pid_started TEXT;
`;

export function migrate(db: Db): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (row.user_version < 1) {
      db.exec(V1);
      db.exec('PRAGMA user_version = 1');
    }
    if (row.user_version < 2) {
      db.exec(V2);
      db.exec('PRAGMA user_version = 2');
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
