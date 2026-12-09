import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate, openDb, type Db } from '../src/db/db.js';
import { backupAutomations, backupDb, pruneBackups, pruneRuns } from '../src/maintenance.js';

let dir: string;
let db: Db;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hey-maint-')); db = openDb(join(dir, 'db.sqlite')); migrate(db); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const NOW = new Date('2026-12-08T12:00:00');

describe('backupDb', () => {
  it('writes a readable copy, once per day, even with a quote in the path', () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('k', 'v')").run();
    const backups = join(dir, "back'ups");
    const file = backupDb(db, backups, NOW);
    expect(file).toBe(join(backups, 'db-20261208.sqlite'));
    const copy = openDb(file);
    expect((copy.prepare("SELECT value FROM settings WHERE key = 'k'").get() as { value: string }).value).toBe('v');
    copy.close();
    utimesSync(file, NOW, NOW);
    db.prepare("UPDATE settings SET value = 'w' WHERE key = 'k'").run();
    expect(backupDb(db, backups, NOW)).toBe(file); // fresh copy of the day is kept
    const again = openDb(file);
    expect((again.prepare("SELECT value FROM settings WHERE key = 'k'").get() as { value: string }).value).toBe('v');
    again.close();
    expect(readdirSync(backups)).toEqual(['db-20261208.sqlite']);
  });
});

describe('backupDb refresh', () => {
  const val = (f: string): string => { const c = openDb(f); const v = (c.prepare("SELECT value FROM settings WHERE key = 'k'").get() as { value: string }).value; c.close(); return v; };
  it('replaces the copy of the day (atomically) when it is older than 6h, or when forced, and leaves no temp file', () => {
    const backups = join(dir, 'b2');
    db.prepare("INSERT INTO settings (key, value) VALUES ('k', 'v1')").run();
    const file = backupDb(db, backups, NOW);
    const old = new Date(NOW.getTime() - 7 * 3_600_000);
    utimesSync(file, old, old);
    db.prepare("UPDATE settings SET value = 'v2' WHERE key = 'k'").run();
    backupDb(db, backups, NOW);
    expect(val(file)).toBe('v2');
    db.prepare("UPDATE settings SET value = 'v3' WHERE key = 'k'").run();
    backupDb(db, backups, NOW); // fresh now: kept
    expect(val(file)).toBe('v2');
    backupDb(db, backups, NOW, { force: true }); // service stopping
    expect(val(file)).toBe('v3');
    expect(readdirSync(backups)).toEqual(['db-20261208.sqlite']);
  });
});

describe('pruneBackups', () => {
  it('removes stale temp leftovers older than one day and keeps recent ones', () => {
    const b = join(dir, 'b3');
    mkdirSync(join(b, '.tmp-automations-1-2'), { recursive: true });
    writeFileSync(join(b, '.tmp-automations-1-2', 'x'), 'x');
    writeFileSync(join(b, '.tmp-db-1-2.sqlite'), 'x');
    writeFileSync(join(b, '.tmp-db-9-9.sqlite'), 'x');
    const old = new Date(NOW.getTime() - 2 * 86_400_000);
    utimesSync(join(b, '.tmp-automations-1-2'), old, old);
    utimesSync(join(b, '.tmp-db-1-2.sqlite'), old, old);
    pruneBackups(b, 14, NOW);
    expect(readdirSync(b)).toEqual(['.tmp-db-9-9.sqlite']);
  });

  it('keeps the newest 14', () => {
    const b = join(dir, 'b');
    mkdirSync(b);
    for (let d = 1; d <= 20; d++) writeFileSync(join(b, `db-202612${String(d).padStart(2, '0')}.sqlite`), 'x');
    writeFileSync(join(b, 'notes.txt'), 'keep me');
    expect(pruneBackups(b, 14)).toBe(6);
    const left = readdirSync(b);
    expect(left).toContain('db-20261220.sqlite');
    expect(left).toContain('db-20261207.sqlite');
    expect(left).not.toContain('db-20261206.sqlite');
    expect(left).toContain('notes.txt');
  });
});

describe('backupAutomations', () => {
  it('copies files without .git and node_modules and keeps file contents identical', () => {
    const src = join(dir, 'automations');
    mkdirSync(join(src, 'a', '.git'), { recursive: true });
    mkdirSync(join(src, '.git'));
    mkdirSync(join(src, 'a', 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(src, '.git', 'HEAD'), 'ref');
    writeFileSync(join(src, 'a', 'node_modules', 'x', 'i.js'), 'dep');
    const bytes = Buffer.from([0, 1, 2, 255, 254, 13, 10]);
    writeFileSync(join(src, 'a', 'run.ps1'), bytes);
    writeFileSync(join(src, 'a', 'automation.yaml'), 'name: Ação\n');
    const out = backupAutomations(src, join(dir, 'backups'), NOW);
    expect(out).toBe(join(dir, 'backups', 'automations-20261208'));
    expect(readFileSync(join(out, 'a', 'run.ps1')).equals(bytes)).toBe(true);
    expect(readFileSync(join(out, 'a', 'automation.yaml'), 'utf8')).toBe('name: Ação\n');
    expect(existsSync(join(out, '.git'))).toBe(false);
    expect(existsSync(join(out, 'a', '.git'))).toBe(false);
    expect(existsSync(join(out, 'a', 'node_modules'))).toBe(false);
    expect(backupAutomations(src, join(dir, 'backups'), NOW)).toBe(out); // idempotent
  });
});

describe('backupAutomations secrets', () => {
  it('never copies .env, *.secret, logs, caches or anything the .gitignore lists', () => {
    const src = join(dir, 'auto2');
    mkdirSync(join(src, 'a', 'logs'), { recursive: true });
    mkdirSync(join(src, 'a', '__pycache__'), { recursive: true });
    mkdirSync(join(src, 'a', '.venv', 'lib'), { recursive: true });
    mkdirSync(join(src, 'a', 'data'), { recursive: true });
    writeFileSync(join(src, '.gitignore'), ['# comment', '*.tok', '/top-secret.txt', 'a/data/', ''].join(String.fromCharCode(10)));
    writeFileSync(join(src, 'a', 'run.ps1'), 'ok');
    writeFileSync(join(src, 'a', '.env'), 'KEY=1');
    writeFileSync(join(src, 'a', '.env.local'), 'KEY=1');
    writeFileSync(join(src, 'a', 'api.secret'), 'x');
    writeFileSync(join(src, 'a', 'logs', 'l.log'), 'x');
    writeFileSync(join(src, 'a', '__pycache__', 'm.pyc'), 'x');
    writeFileSync(join(src, 'a', '.venv', 'lib', 'x'), 'x');
    writeFileSync(join(src, 'a', 'data', 'd.csv'), 'x');
    writeFileSync(join(src, 'a', 'my.tok'), 'x');
    writeFileSync(join(src, 'top-secret.txt'), 'x');
    writeFileSync(join(src, 'a', 'top-secret.txt'), 'kept: pattern is anchored to the root');
    const out = backupAutomations(src, join(dir, 'backups2'), NOW);
    const files: string[] = [];
    const walk = (d: string, rel = ''): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name), `${rel}${e.name}/`); else files.push(`${rel}${e.name}`);
      }
    };
    walk(out);
    expect(files.sort()).toEqual(['.gitignore', 'a/run.ps1', 'a/top-secret.txt']);
  });

  it('a leading **/ pattern matches at any depth, including the own folder of the .gitignore', () => {
    const src = join(dir, 'auto3');
    mkdirSync(join(src, 'a', 'deep', 'er'), { recursive: true });
    writeFileSync(join(src, 'a', '.gitignore'), ['**/credentials.json', '**/cache/', ''].join(String.fromCharCode(10)));
    writeFileSync(join(src, 'a', 'credentials.json'), 'secret');
    writeFileSync(join(src, 'a', 'deep', 'credentials.json'), 'secret');
    writeFileSync(join(src, 'a', 'deep', 'er', 'credentials.json'), 'secret');
    mkdirSync(join(src, 'a', 'cache'));
    writeFileSync(join(src, 'a', 'cache', 'c'), 'x');
    writeFileSync(join(src, 'a', 'deep', 'credentials.json.txt'), 'kept');
    writeFileSync(join(src, 'a', 'run.ps1'), 'ok');
    const out = backupAutomations(src, join(dir, 'backups3'), NOW);
    const files: string[] = [];
    const walk = (d: string, rel = ''): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name), `${rel}${e.name}/`); else files.push(`${rel}${e.name}`);
      }
    };
    walk(out);
    expect(files.sort()).toEqual(['a/.gitignore', 'a/deep/credentials.json.txt', 'a/run.ps1']);
  });
});

describe('pruneRuns', () => {
  function addRun(id: string, finished: string | null, status: string, logPath?: string): void {
    db.prepare('INSERT INTO runs (id, automation_id, trigger, status, queued_at, finished_at, log_path) VALUES (?,?,?,?,?,?,?)')
      .run(id, 'a', 'manual', status, finished ?? '2026-12-08T00:00:00.000Z', finished, logPath ?? join(dir, 'logs', `${id}.log`));
    db.prepare("INSERT INTO run_events (run_id, ts, type, payload) VALUES (?, 't', 'summary', '{}')").run(id);
    mkdirSync(join(dir, 'logs'), { recursive: true });
    writeFileSync(join(dir, 'logs', `${id}.log`), 'log');
    mkdirSync(join(dir, 'runs', id, 'out'), { recursive: true });
    writeFileSync(join(dir, 'runs', id, 'out', 'r.txt'), 'out');
  }

  it('removes only runs older than the limit (rows, logs, run folders)', () => {
    addRun('old1', '2026-10-01T00:00:00.000Z', 'succeeded');
    addRun('new1', '2026-12-01T00:00:00.000Z', 'failed');
    addRun('live', null, 'running');
    expect(pruneRuns(db, dir, 30, NOW)).toBe(1);
    expect(existsSync(join(dir, 'logs', 'old1.log'))).toBe(false);
    expect(existsSync(join(dir, 'runs', 'old1'))).toBe(false);
    expect(existsSync(join(dir, 'logs', 'new1.log'))).toBe(true);
    expect(existsSync(join(dir, 'runs', 'new1', 'out', 'r.txt'))).toBe(true);
    expect(existsSync(join(dir, 'runs', 'live'))).toBe(true);
    const ids = (db.prepare('SELECT id FROM runs ORDER BY id').all() as { id: string }[]).map((r) => r.id);
    expect(ids).toEqual(['live', 'new1']);
    expect((db.prepare('SELECT COUNT(*) AS n FROM run_events').get() as { n: number }).n).toBe(2);
  });

  it('never deletes anything outside dataDir, even if the row points there or the id is hostile', () => {
    const outside = mkdtempSync(join(tmpdir(), 'hey-outside-'));
    const victim = join(outside, 'precious.log');
    writeFileSync(victim, 'keep');
    db.prepare('INSERT INTO runs (id, automation_id, trigger, status, queued_at, finished_at, log_path) VALUES (?,?,?,?,?,?,?)')
      .run('old2', 'a', 'manual', 'succeeded', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', victim);
    db.prepare('INSERT INTO runs (id, automation_id, trigger, status, queued_at, finished_at, log_path) VALUES (?,?,?,?,?,?,?)')
      .run('..', 'a', 'manual', 'succeeded', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', null);
    mkdirSync(join(dir, 'runs'), { recursive: true });
    writeFileSync(join(dir, 'marker.txt'), 'keep');
    pruneRuns(db, dir, 30, NOW);
    expect(existsSync(victim)).toBe(true);
    expect(existsSync(join(dir, 'marker.txt'))).toBe(true);
    expect(existsSync(join(dir, 'db.sqlite'))).toBe(true);
    rmSync(outside, { recursive: true, force: true });
  });
});
