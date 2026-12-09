import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import type { Manifest } from '../src/manifest/schema.js';
import type { AppConfig } from '../src/config.js';
import { realProc, type ProcTools } from '../src/runner/proc.js';
import type { RunHandle, RunProcessOptions, RunProcessResult } from '../src/runner/process.js';

let dir: string;
let db: Db;
let manifests: Manifest[];
let started: RunProcessOptions[];
let idSeq = 0;
const spawned: number[] = [];

const mk = (id: string): Manifest => ({
  id, name: id, description: id, kind: 'script', command: 'node', args: [], cwd: dir, env: {}, external: false,
  triggers: [], sends_external: false, mode: 'draft_only', auto_confirmed: false, timeout_sec: 30,
  retry: { limit: 0, interval_sec: 60, jitter: 0 }, concurrency: 1, overlap: 'skip', locks: [],
  since: { max_window_hours: null }, catchup_window_hours: 24,
});
function fakeStart(o: RunProcessOptions): RunHandle {
  started.push(o);
  let resolve!: (r: RunProcessResult) => void;
  const result = new Promise<RunProcessResult>((r) => (resolve = r));
  return { pid: 4242, result, async cancel() { resolve({ exitCode: 1, timedOut: false, cancelled: true, truncated: false, durationMs: 1 }); await result; } };
}
function engine(proc?: ProcTools): Engine {
  const config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 1, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
  return new Engine({ db, config, manifests: () => manifests, now: () => new Date('2026-06-01T10:00:00Z'), start: fakeStart, newId: () => `run${++idSeq}`, ...(proc ? { proc } : {}) });
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitDead(pid: number, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!alive(pid)) return true; await sleep(100); }
  return !alive(pid);
}

/** Pai desligado que lança um filho (árvore de 2 níveis) e grava o pid do filho num ficheiro. */
function spawnDetachedTree(): { parent: number; child: () => number } {
  const pidFile = join(dir, 'child.pid');
  const script = join(dir, 'tree.mjs');
  writeFileSync(script, `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
setInterval(() => {}, 1000);`);
  const p = spawn(process.execPath, [script], { detached: true, stdio: 'ignore', windowsHide: true });
  p.unref();
  spawned.push(p.pid!);
  return { parent: p.pid!, child: () => Number(readFileSync(pidFile, 'utf8')) };
}
async function waitFile(f: string): Promise<void> {
  const end = Date.now() + 8000;
  while (!existsSync(f) && Date.now() < end) await sleep(50);
}
function insertRunning(id: string, pid: number | null, pidStarted: string | null, scheduledFor: string | null = null): void {
  db.prepare("INSERT INTO runs (id, automation_id, trigger, status, attempt, queued_at, started_at, mode, scheduled_for, pid, pid_started) VALUES (?, 'a', 'schedule', 'running', 1, 'x', 'x', 'live', ?, ?, ?)")
    .run(id, scheduledFor, pid, pidStarted);
}
const row = (id: string) => db.prepare('SELECT status, error FROM runs WHERE id = ?').get(id) as { status: string; error: string };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-orph-'));
  db = openDb(':memory:');
  migrate(db);
  manifests = [mk('a')];
  started = [];
});
afterEach(() => {
  for (const pid of spawned.splice(0)) { try { process.kill(pid, 'SIGKILL'); } catch { /* já morto */ } }
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('orphans: pid and process tree', () => {
  it('migration adds pid and pid_started to runs', () => {
    const cols = (db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['pid', 'pid_started']));
  });

  it('a started run stores its pid and, asynchronously, the process creation time', async () => {
    const e = engine({ startTime: async () => 'T0', startTimeSync: () => 'T0', killTreeSync: () => {} });
    const run = e.enqueue('a', 'manual', { actor: 't' });
    await sleep(20);
    expect(db.prepare('SELECT pid, pid_started FROM runs WHERE id = ?').get(run.id)).toEqual({ pid: 4242, pid_started: 'T0' });
  });

  // CI skip: real powershell.exe on the GitHub runner has erratic 10-30 s cold starts; runs locally.
  it.skipIf(process.env.CI === 'true')('kills the leftover process TREE when pid and creation time match, and marks the run lost', async () => {
    const t = spawnDetachedTree();
    await waitFile(join(dir, 'child.pid'));
    const child = t.child();
    spawned.push(child);
    expect(alive(t.parent)).toBe(true);
    expect(alive(child)).toBe(true);
    const created = realProc.startTimeSync(t.parent);
    expect(created).toBeTruthy();
    insertRunning('orph', t.parent, created);
    expect(engine(realProc).recoverOrphans()).toBe(1);
    expect(row('orph').status).toBe('lost');
    expect(row('orph').error).toMatch(/killed/);
    expect(await waitDead(t.parent)).toBe(true);
    expect(await waitDead(child)).toBe(true);
  }, 30_000);

  // CI skip: real powershell.exe on the GitHub runner has erratic 10-30 s cold starts; runs locally.
  it.skipIf(process.env.CI === 'true')('does NOT kill a live process whose creation time differs (recycled pid)', async () => {
    const t = spawnDetachedTree();
    await waitFile(join(dir, 'child.pid'));
    spawned.push(t.child());
    insertRunning('orph', t.parent, '1999-01-01T00:00:00.0000000Z');
    engine(realProc).recoverOrphans();
    expect(row('orph').status).toBe('lost');
    expect(row('orph').error).toMatch(/not killed/);
    await sleep(300);
    expect(alive(t.parent)).toBe(true);
    expect(alive(t.child())).toBe(true);
  }, 30_000);

  it('does not kill when the creation time was never recorded', async () => {
    const t = spawnDetachedTree();
    await waitFile(join(dir, 'child.pid'));
    spawned.push(t.child());
    insertRunning('orph', t.parent, null);
    engine(realProc).recoverOrphans();
    expect(row('orph').status).toBe('lost');
    expect(alive(t.parent)).toBe(true);
  }, 30_000);

  it('a dead pid is just marked lost', () => {
    insertRunning('orph', 2_000_000_000, 'T0');
    expect(engine(realProc).recoverOrphans()).toBe(1);
    expect(row('orph').status).toBe('lost');
  });

  it('the scheduler cannot re-launch the slot of an orphaned run', () => {
    const slot = '2026-06-01T09:00:00.000Z';
    insertRunning('orph', null, null, slot);
    const e = engine();
    e.recoverOrphans();
    const again = e.enqueue('a', 'schedule', { actor: 'scheduler', scheduledFor: new Date(slot) });
    expect(again.status).toBe('skipped');
    expect(again.error).toMatch(/already/);
    expect(started).toHaveLength(0);
    const other = e.enqueue('a', 'schedule', { actor: 'scheduler', scheduledFor: new Date('2026-06-01T10:00:00.000Z') });
    expect(other.status).toBe('queued');
  });
});
