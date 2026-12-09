import { describe, it, expect } from 'vitest';
import { mkdtempSync, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDb, migrate } from '../src/db/db.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'heyauto-db-'));

describe('db', () => {
  it('migrate is idempotent and sets user_version 2', () => {
    const dir = tmp();
    const file = join(dir, 'nested', 'db.sqlite');
    const db = openDb(file);
    expect(existsSync(file)).toBe(true);
    migrate(db);
    migrate(db);
    const v = db.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(v.user_version).toBe(2);
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name);
    for (const t of ['automation_state', 'config_values', 'config_history', 'runs', 'run_events', 'audit_log', 'settings', 'users', 'sessions', 'tokens']) {
      expect(names).toContain(t);
    }
    expect((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1);
    expect((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
    expect((db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout).toBe(5000);
    db.close();
  });
  it('second connection migrating an already-migrated file does not throw', () => {
    const file = join(tmp(), 'db.sqlite');
    const a = openDb(file);
    const b = openDb(file);
    migrate(a);
    expect(() => migrate(b)).not.toThrow();
    expect((b.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(2);
    a.close();
    b.close();
  });
});

describe('loadConfig', () => {
  it('loadConfig defaults', () => {
    const c = loadConfig({});
    expect(c.port).toBe(4747);
    expect(c.tz).toBe('Europe/Lisbon');
    expect(c.globalConcurrency).toBe(2);
    expect(c.logRetentionDays).toBe(30);
    const home = join(homedir(), 'HeyAutomation');
    expect(c.dataDir).toBe(join(home, 'data'));
    expect(c.automationsDir).toBe(join(home, 'automations'));
    expect(c.documentsDir).toBe(join(home, 'documents'));
  });
  it('HEYAUTO_HOME moves all three folders; explicit variables still win', () => {
    const h = join(tmpdir(), 'hey-home');
    const c = loadConfig({ HEYAUTO_HOME: h });
    expect(c.dataDir).toBe(join(h, 'data'));
    expect(c.automationsDir).toBe(join(h, 'automations'));
    expect(c.documentsDir).toBe(join(h, 'documents'));
    expect(loadConfig({ HEYAUTO_HOME: h, HEYAUTO_DATA_DIR: join(h, 'elsewhere') }).dataDir).toBe(join(h, 'elsewhere'));
  });
  it('loadConfig env override', () => {
    const c = loadConfig({ HEYAUTO_PORT: '5000', HEYAUTO_TZ: 'UTC', HEYAUTO_DATA_DIR: String.raw`X:\d`, HEYAUTO_GLOBAL_CONCURRENCY: '4', HEYAUTO_LOG_RETENTION_DAYS: '7', HEYAUTO_AUTOMATIONS_DIR: String.raw`X:\a`, HEYAUTO_DOCUMENTS_DIR: String.raw`X:\doc` });
    expect(c).toEqual({ port: 5000, tz: 'UTC', dataDir: String.raw`X:\d`, globalConcurrency: 4, logRetentionDays: 7, automationsDir: String.raw`X:\a`, documentsDir: String.raw`X:\doc` });
  });
  it('rejects invalid port', () => {
    for (const v of ['0', '65536', 'abc', '-1', '1.5']) expect(() => loadConfig({ HEYAUTO_PORT: v })).toThrow(/HEYAUTO_PORT/);
    expect(loadConfig({ HEYAUTO_PORT: '65535' }).port).toBe(65535);
  });
  it('rejects invalid concurrency and retention', () => {
    expect(() => loadConfig({ HEYAUTO_GLOBAL_CONCURRENCY: '0' })).toThrow(/HEYAUTO_GLOBAL_CONCURRENCY/);
    expect(() => loadConfig({ HEYAUTO_LOG_RETENTION_DAYS: '0' })).toThrow(/HEYAUTO_LOG_RETENTION_DAYS/);
    expect(() => loadConfig({ HEYAUTO_LOG_RETENTION_DAYS: 'x' })).toThrow(/HEYAUTO_LOG_RETENTION_DAYS/);
  });
  it('rejects invalid timezone', () => {
    expect(() => loadConfig({ HEYAUTO_TZ: 'Not/AZone' })).toThrow(/HEYAUTO_TZ/);
  });
});
