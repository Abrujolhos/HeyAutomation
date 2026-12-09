import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import type { Manifest } from '../src/manifest/schema.js';
import { startProcess, type RunHandle, type RunProcessOptions, type RunProcessResult } from '../src/runner/process.js';
import type { AppConfig } from '../src/config.js';

interface Fake { opts: RunProcessOptions; finish: (r?: Partial<RunProcessResult>) => void; cancelled: boolean }

let dir: string;
let db: Db;
let clock: number;
let manifests: Manifest[];
let fakes: Fake[];
let seq: number;
let concurrency: number;

const mk = (id: string, over: Partial<Manifest> = {}): Manifest => ({
  id, name: id, description: id, kind: 'script', command: 'node', args: [], cwd: dir, env: {}, external: false,
  triggers: [], sends_external: false, mode: 'draft_only', auto_confirmed: false, timeout_sec: 30,
  retry: { limit: 0, interval_sec: 60, jitter: 0 }, concurrency: 1, overlap: 'skip', locks: [],
  since: { max_window_hours: null }, catchup_window_hours: 24, ...over,
});

function fakeStart(o: RunProcessOptions): RunHandle {
  let resolve!: (r: RunProcessResult) => void;
  const result = new Promise<RunProcessResult>((r) => (resolve = r));
  const f: Fake = {
    opts: o, cancelled: false,
    finish: (r = {}) => resolve({ exitCode: 0, timedOut: false, cancelled: false, truncated: false, durationMs: 1, ...r }),
  };
  fakes.push(f);
  return {
    pid: 1,
    result,
    async cancel() { f.cancelled = true; f.finish({ exitCode: 1, cancelled: true }); await result; },
  };
}

const tick = () => new Promise((r) => setImmediate(r));
let unavailable: string[] = [];
function engine(): Engine {
  const config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 1, tz: 'UTC', globalConcurrency: concurrency, logRetentionDays: 30 } as AppConfig;
  return new Engine({ db, config, manifests: () => manifests, now: () => new Date(clock), start: fakeStart, newId: () => `run${++seq}`, unavailable: () => unavailable });
}
const status = (id: string) => (db.prepare('SELECT status FROM runs WHERE id = ?').get(id) as { status: string }).status;
const opts = { actor: 'test' };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-engine-'));
  db = openDb(':memory:');
  migrate(db);
  clock = Date.parse('2026-06-01T10:00:00Z');
  manifests = [];
  fakes = [];
  seq = 0;
  concurrency = 2;
  unavailable = [];
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('engine Plan A: external sends are always draft', () => {
  const sender = (over: Partial<Manifest> = {}) => mk('s', { sends_external: true, mode: 'auto', auto_confirmed: true, overlap: 'queue', retry: { limit: 2, interval_sec: 0, jitter: 0 }, ...over });
  it('first run, queued run and retry all get HEYAUTO_MODE=draft', async () => {
    manifests = [sender()];
    const e = engine();
    const r1 = e.enqueue('s', 'manual', opts);
    const r2 = e.enqueue('s', 'manual', opts); // fica em fila
    expect(r1.mode).toBe('draft');
    expect(r2.mode).toBe('draft');
    fakes[0]!.finish({ exitCode: 1 });
    await tick();
    expect(fakes).toHaveLength(2); // o da fila arranca
    fakes[1]!.finish({ exitCode: 1 });
    await tick();
    fakes[2]!.finish();
    await tick();
    expect(fakes.length).toBeGreaterThanOrEqual(3);
    for (const f of fakes) expect(f.opts.env.HEYAUTO_MODE).toBe('draft');
    const modes = (db.prepare('SELECT mode FROM runs').all() as { mode: string }[]).map((r) => r.mode);
    expect(new Set(modes)).toEqual(new Set(['draft']));
  });
  it('effectiveMode explains why', async () => {
    const { effectiveMode } = await import('../src/engine/mode.js');
    expect(effectiveMode(sender())).toMatchObject({ mode: 'draft' });
    expect(effectiveMode(sender()).reason).toMatch(/aprova/i);
    expect(effectiveMode(mk('p'))).toEqual({ mode: 'live', reason: null });
  });
});

describe('engine manual since', () => {
  it('clamps a manual since to now - since.max_window_hours', () => {
    manifests = [mk('a', { since: { max_window_hours: 48 } })];
    const run = engine().enqueue('a', 'manual', { ...opts, since: new Date('1970-01-01T00:00:00Z') });
    expect(run.since).toBe(new Date(clock - 48 * 3600_000).toISOString());
    const ok = engine().enqueue('a', 'manual', { ...opts, since: new Date(clock - 3600_000) });
    expect(ok.since).toBe(new Date(clock - 3600_000).toISOString());
  });
  it('rejects a future manual since', () => {
    manifests = [mk('a', { since: { max_window_hours: 48 } })];
    expect(() => engine().enqueue('a', 'manual', { ...opts, since: new Date(clock + 3600_000) })).toThrow(/future/);
    expect(db.prepare('SELECT COUNT(*) AS n FROM runs').get()).toEqual({ n: 0 });
  });
});

describe('engine', () => {
  it('respects global concurrency 2', async () => {
    manifests = [mk('a'), mk('b'), mk('c')];
    const e = engine();
    const runs = ['a', 'b', 'c'].map((id) => e.enqueue(id, 'manual', opts));
    expect(fakes).toHaveLength(2);
    expect(status(runs[2]!.id)).toBe('queued');
    fakes[0]!.finish();
    await tick();
    expect(fakes).toHaveLength(3);
    fakes.forEach((f) => f.finish());
    await e.onIdle();
    expect(runs.map((r) => status(r.id))).toEqual(['succeeded', 'succeeded', 'succeeded']);
  });

  it('runs one execution per automation', async () => {
    manifests = [mk('a', { overlap: 'queue' })];
    const e = engine();
    const r1 = e.enqueue('a', 'manual', opts);
    const r2 = e.enqueue('a', 'manual', opts);
    expect(fakes).toHaveLength(1);
    expect(status(r2.id)).toBe('queued');
    fakes[0]!.finish();
    await tick();
    expect(fakes).toHaveLength(2);
    fakes[1]!.finish();
    await e.onIdle();
    expect(status(r1.id)).toBe('succeeded');
    expect(status(r2.id)).toBe('succeeded');
  });

  it('overlap skip records a skipped run', () => {
    manifests = [mk('a')];
    const e = engine();
    e.enqueue('a', 'manual', opts);
    const r2 = e.enqueue('a', 'schedule', opts);
    expect(r2.status).toBe('skipped');
    expect(r2.error).toMatch(/overlap/);
    expect(fakes).toHaveLength(1);
  });

  it('overlap queue accepts at most one queued run', () => {
    manifests = [mk('a', { overlap: 'queue' })];
    const e = engine();
    e.enqueue('a', 'manual', opts);
    expect(e.enqueue('a', 'schedule', opts).status).toBe('queued');
    expect(e.enqueue('a', 'schedule', opts).status).toBe('skipped');
  });

  it('lock blocks second automation using the same lock', async () => {
    manifests = [mk('a', { locks: ['chrome'] }), mk('b', { locks: ['chrome'] }), mk('c')];
    const e = engine();
    e.enqueue('a', 'manual', opts);
    const b = e.enqueue('b', 'manual', opts);
    const c = e.enqueue('c', 'manual', opts);
    expect(fakes.map((f) => f.opts.env.HEYAUTO_AUTOMATION_ID)).toEqual(['a', 'c']);
    expect(status(b.id)).toBe('queued');
    fakes[0]!.finish();
    await tick();
    expect(fakes.map((f) => f.opts.env.HEYAUTO_AUTOMATION_ID)).toEqual(['a', 'c', 'b']);
    fakes.forEach((f) => f.finish());
    await e.onIdle();
    expect(status(c.id)).toBe('succeeded');
  });

  it('retry waits for not_before and stops at limit', async () => {
    manifests = [mk('a', { retry: { limit: 2, interval_sec: 60, jitter: 0 } })];
    const e = engine();
    const r1 = e.enqueue('a', 'manual', opts);
    fakes[0]!.finish({ exitCode: 1 });
    await tick();
    expect(status(r1.id)).toBe('failed');
    const retry = db.prepare("SELECT * FROM runs WHERE trigger = 'retry'").get() as { id: string; attempt: number; not_before: string; parent_run_id: string };
    expect(retry.attempt).toBe(2);
    expect(retry.parent_run_id).toBe(r1.id);
    expect(retry.not_before).toBe(new Date(clock + 60_000).toISOString());
    e.pump();
    expect(fakes).toHaveLength(1);
    clock += 60_000;
    e.pump();
    expect(fakes).toHaveLength(2);
    fakes[1]!.finish({ exitCode: 1 });
    await tick();
    clock += 60_000;
    e.pump();
    expect(fakes).toHaveLength(3);
    fakes[2]!.finish({ exitCode: 1 });
    await e.onIdle();
    const all = db.prepare('SELECT attempt, status FROM runs ORDER BY rowid').all() as { attempt: number; status: string }[];
    expect(all.map((r) => r.attempt)).toEqual([1, 2, 3]);
    expect(all.every((r) => r.status === 'failed')).toBe(true);
  });

  it('three consecutive failures pause the automation', async () => {
    manifests = [mk('a')];
    const e = engine();
    for (let i = 0; i < 3; i++) {
      e.enqueue('a', 'manual', opts);
      fakes[i]!.finish({ exitCode: 2 });
      await e.onIdle();
    }
    const s = db.prepare('SELECT paused, pause_reason FROM automation_state WHERE id = ?').get('a') as { paused: number; pause_reason: string };
    expect(s).toEqual({ paused: 1, pause_reason: 'circuit_breaker' });
    expect(e.enqueue('a', 'schedule', opts).status).toBe('skipped');
  });

  it('a success resets the failure counter', async () => {
    manifests = [mk('a')];
    const e = engine();
    const codes = [1, 1, 0, 1, 1];
    for (let i = 0; i < codes.length; i++) {
      e.enqueue('a', 'manual', opts);
      fakes[i]!.finish({ exitCode: codes[i]! });
      await e.onIdle();
    }
    const s = db.prepare('SELECT paused, consecutive_failures FROM automation_state WHERE id = ?').get('a') as { paused: number; consecutive_failures: number };
    expect(s).toEqual({ paused: 0, consecutive_failures: 2 });
  });

  it('kill switch cancels running and queued runs and blocks enqueue until released', async () => {
    manifests = [mk('a'), mk('b'), mk('c')];
    const e = engine();
    const runs = ['a', 'b', 'c'].map((id) => e.enqueue(id, 'manual', opts));
    await e.engageKillSwitch('panic', 'admin');
    expect(runs.map((r) => status(r.id))).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect(fakes.every((f) => f.cancelled)).toBe(true);
    expect(e.killSwitch()).toMatchObject({ engaged: true, reason: 'panic' });
    const blocked = e.enqueue('a', 'manual', opts);
    expect(blocked.status).toBe('skipped');
    expect(blocked.error).toMatch(/kill switch/);
    expect(fakes).toHaveLength(2);
    e.releaseKillSwitch('admin');
    expect(e.killSwitch().engaged).toBe(false);
    expect(e.enqueue('a', 'manual', opts).status).toBe('queued');
    expect(fakes).toHaveLength(3);
  });

  it('paused automation refuses scheduled runs but accepts manual with force', () => {
    manifests = [mk('a')];
    const e = engine();
    e.pause('a', 'admin');
    expect(e.enqueue('a', 'schedule', opts).status).toBe('skipped');
    expect(e.enqueue('a', 'manual', opts).status).toBe('skipped');
    expect(e.enqueue('a', 'manual', { ...opts, force: true }).status).toBe('queued');
    expect(fakes).toHaveLength(1);
  });

  it('pause with paused_until expires by itself and resume clears it', () => {
    manifests = [mk('a')];
    const e = engine();
    e.pause('a', 'admin', new Date(clock + 1000));
    expect(e.enqueue('a', 'schedule', opts).status).toBe('skipped');
    clock += 2000;
    expect(e.enqueue('a', 'schedule', opts).status).toBe('queued');
    e.pause('a', 'admin');
    e.resume('a', 'admin');
    const s = db.prepare('SELECT paused, pause_reason FROM automation_state WHERE id = ?').get('a') as { paused: number; pause_reason: string | null };
    expect(s).toEqual({ paused: 0, pause_reason: null });
  });

  it('recoverOrphans marks running as lost and does not re-run them', () => {
    manifests = [mk('a')];
    db.prepare("INSERT INTO runs (id, automation_id, trigger, status, attempt, queued_at, started_at) VALUES ('old','a','schedule','running',1,'x','x')").run();
    const e = engine();
    expect(e.recoverOrphans()).toBe(1);
    e.pump();
    expect(status('old')).toBe('lost');
    expect(fakes).toHaveLength(0);
  });

  it('sends_external always runs in draft in Plan A (even mode auto + auto_confirmed); only non-sending automations are live', () => {
    manifests = [
      mk('plain'),
      mk('ext', { sends_external: true, mode: 'approval' }),
      mk('auto-no', { sends_external: true, mode: 'auto', auto_confirmed: false }),
      mk('auto-yes', { sends_external: true, mode: 'auto', auto_confirmed: true }),
    ];
    concurrency = 4;
    const e = engine();
    manifests.forEach((m) => e.enqueue(m.id, 'manual', opts));
    const modes = Object.fromEntries(fakes.map((f) => [f.opts.env.HEYAUTO_AUTOMATION_ID, f.opts.env.HEYAUTO_MODE]));
    expect(modes).toEqual({ plain: 'live', ext: 'draft', 'auto-no': 'draft', 'auto-yes': 'draft' });
  });

  it('a queued run starts in draft when the manifest began sending externally after enqueue', async () => {
    manifests = [mk('a', { overlap: 'queue' })];
    const e = engine();
    e.enqueue('a', 'manual', opts);
    const r2 = e.enqueue('a', 'manual', opts); // fica queued com mode live
    expect((db.prepare('SELECT mode FROM runs WHERE id = ?').get(r2.id) as { mode: string }).mode).toBe('live');
    manifests = [mk('a', { overlap: 'queue', sends_external: true, mode: 'approval' })]; // recarregado
    fakes[0]!.finish();
    await tick();
    expect(fakes).toHaveLength(2);
    expect(fakes[1]!.opts.env.HEYAUTO_MODE).toBe('draft');
    expect((db.prepare('SELECT mode FROM runs WHERE id = ?').get(r2.id) as { mode: string }).mode).toBe('draft');
    fakes[1]!.finish();
    await e.onIdle();
  });

  it('a queued draft run never becomes live when the manifest relaxes', async () => {
    manifests = [mk('a', { overlap: 'queue', sends_external: true, mode: 'approval' })];
    const e = engine();
    e.enqueue('a', 'manual', opts);
    const r2 = e.enqueue('a', 'manual', opts);
    manifests = [mk('a', { overlap: 'queue' })];
    fakes[0]!.finish();
    await tick();
    expect(fakes[1]!.opts.env.HEYAUTO_MODE).toBe('draft');
    expect((db.prepare('SELECT mode FROM runs WHERE id = ?').get(r2.id) as { mode: string }).mode).toBe('draft');
    fakes[1]!.finish();
    await e.onIdle();
  });

  it('kill switch persists across a new Engine instance', async () => {
    manifests = [mk('a')];
    const e1 = engine();
    await e1.engageKillSwitch('panic', 'admin');
    const e2 = engine();
    expect(e2.killSwitch()).toMatchObject({ engaged: true, reason: 'panic' });
    const r = e2.enqueue('a', 'manual', opts);
    expect(r.status).toBe('skipped');
    expect(fakes).toHaveLength(0);
  });

  it('a failed run schedules no retry when the automation was paused meanwhile', async () => {
    manifests = [mk('a', { retry: { limit: 2, interval_sec: 60, jitter: 0 } })];
    const e = engine();
    e.enqueue('a', 'manual', opts);
    e.pause('a', 'admin');
    fakes[0]!.finish({ exitCode: 1 });
    await e.onIdle();
    expect(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE trigger = 'retry'").get()).toEqual({ n: 0 });
  });

  it('a failed run schedules no retry while the kill switch is engaged', async () => {
    manifests = [mk('a', { retry: { limit: 2, interval_sec: 60, jitter: 0 } })];
    const e = engine();
    e.enqueue('a', 'manual', opts);
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('kill_switch', JSON.stringify({ reason: 'x', at: new Date(clock).toISOString() }));
    fakes[0]!.finish({ exitCode: 1 });
    await e.onIdle();
    expect(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE trigger = 'retry'").get()).toEqual({ n: 0 });
  });

  it('overlap queue with a retry: both queued runs execute, one at a time', async () => {
    manifests = [mk('a', { overlap: 'queue', retry: { limit: 1, interval_sec: 60, jitter: 0 } })];
    const e = engine();
    const r1 = e.enqueue('a', 'manual', opts);
    const r2 = e.enqueue('a', 'manual', opts);
    expect(status(r2.id)).toBe('queued');
    fakes[0]!.finish({ exitCode: 1 });
    await tick();
    expect(status(r1.id)).toBe('failed');
    expect(status(r2.id)).toBe('running'); // r2 já arrancou; a retry espera not_before
    expect(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status = 'queued'").get()).toEqual({ n: 1 });
    expect(fakes).toHaveLength(2);
    fakes[1]!.finish();
    await tick();
    expect(fakes).toHaveLength(2); // retry ainda não é devida
    clock += 60_000;
    e.pump();
    expect(fakes).toHaveLength(3);
    fakes[2]!.finish();
    await e.onIdle();
    expect(db.prepare('SELECT trigger, status FROM runs ORDER BY rowid').all()).toEqual([
      { trigger: 'manual', status: 'failed' }, { trigger: 'manual', status: 'succeeded' }, { trigger: 'retry', status: 'succeeded' },
    ]);
  });

  it('contract env is applied last and manifest or process env cannot override it', () => {
    process.env.HEYAUTO_RUN_ID = 'from-process';
    process.env.HEYAUTO_PORT = '9';
    try {
      manifests = [mk('a', { env: { FOO: 'bar', HEYAUTO_MODE: 'live', heyauto_out_dir: 'x' } })];
      engine().enqueue('a', 'manual', { ...opts, since: new Date('2026-05-31T00:00:00Z') });
    } finally {
      delete process.env.HEYAUTO_RUN_ID;
      delete process.env.HEYAUTO_PORT;
    }
    const env = fakes[0]!.opts.env;
    expect(env.FOO).toBe('bar');
    expect(env.HEYAUTO_RUN_ID).toBe('run1');
    expect(env.HEYAUTO_MODE).toBe('live');
    expect(env.HEYAUTO_SINCE).toBe('2026-05-31T00:00:00.000Z');
    expect(env.HEYAUTO_PORT).toBeUndefined();
    expect(env.heyauto_out_dir).toBeUndefined();
    expect(env.HEYAUTO_DOCS_DIR).toBe(join(dir, 'docs', 'a'));
    expect(env.HEYAUTO_OUT_DIR).toBe(join(dir, 'data', 'runs', 'run1', 'out'));
  });

  it('forces draft mode in the contract even if the manifest tries live for a sending automation', () => {
    manifests = [mk('a', { sends_external: true, mode: 'approval', env: { HEYAUTO_MODE: 'live' } })];
    engine().enqueue('a', 'manual', opts);
    expect(fakes[0]!.opts.env.HEYAUTO_MODE).toBe('draft');
  });

  it('writes params.json and config.json with stored values over defaults, and renders args', () => {
    manifests = [mk('a', { args: ['--who', '{{config.who}}', '--mode={{mode}}'], config_defaults: { who: 'default', keep: 1 } })];
    db.prepare("INSERT INTO config_values (automation_id, json, version, updated_at) VALUES ('a', ?, 1, 'x')").run(JSON.stringify({ who: 'a b "c"' }));
    engine().enqueue('a', 'manual', opts);
    const env = fakes[0]!.opts.env;
    expect(JSON.parse(readFileSync(env.HEYAUTO_CONFIG_FILE!, 'utf8'))).toEqual({ who: 'a b "c"', keep: 1 });
    expect(JSON.parse(readFileSync(env.HEYAUTO_PARAMS_FILE!, 'utf8'))).toMatchObject({ runId: 'run1', automationId: 'a', trigger: 'manual', mode: 'live' });
    expect(fakes[0]!.opts.args).toEqual(['--who', 'a b "c"', '--mode=live']);
    expect(existsSync(env.HEYAUTO_OUT_DIR!)).toBe(true);
  });

  it('an unsafe config value (newline, leading flag) fails the run without spawning', async () => {
    manifests = [mk('a', { args: ['{{config.q}}'] })];
    db.prepare("INSERT INTO config_values (automation_id, json, version, updated_at) VALUES ('a', ?, 1, 'x')").run(JSON.stringify({ q: '--live\nX' }));
    const run = engine().enqueue('a', 'manual', opts);
    await tick();
    expect(fakes).toHaveLength(0);
    const row = db.prepare('SELECT status, error FROM runs WHERE id = ?').get(run.id) as { status: string; error: string };
    expect(row.status).toBe('failed');
    expect(row.error).toMatch(/unsafe argument/);
  });

  it('a placeholder error fails the run without spawning', async () => {
    manifests = [mk('a', { args: ['{{config.missing}}'] })];
    const e = engine();
    const r = e.enqueue('a', 'manual', opts);
    expect(fakes).toHaveLength(0);
    expect(status(r.id)).toBe('failed');
  });

  it('spawn failure (exitCode null) is recorded as failed, not thrown', async () => {
    manifests = [mk('a')];
    const e = engine();
    const r = e.enqueue('a', 'manual', opts);
    fakes[0]!.finish({ exitCode: null });
    await e.onIdle();
    const row = db.prepare('SELECT status, error FROM runs WHERE id = ?').get(r.id) as { status: string; error: string };
    expect(row.status).toBe('failed');
    expect(row.error).toMatch(/failed to start/);
  });

  it('a synchronous throw from start is recorded as failed', () => {
    manifests = [mk('a')];
    const config = { dataDir: join(dir, 'data'), automationsDir: '', documentsDir: join(dir, 'docs'), port: 1, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
    const e = new Engine({ db, config, manifests: () => manifests, now: () => new Date(clock), start: () => { throw new Error('boom'); }, newId: () => 'x1' });
    const r = e.enqueue('a', 'manual', opts);
    expect(r.status).toBe('queued');
    expect(status('x1')).toBe('failed');
  });

  it('timeout is recorded as failed with a clear error', async () => {
    manifests = [mk('a', { timeout_sec: 5 })];
    const e = engine();
    const r = e.enqueue('a', 'manual', opts);
    fakes[0]!.finish({ exitCode: 1, timedOut: true });
    await e.onIdle();
    expect((db.prepare('SELECT error FROM runs WHERE id = ?').get(r.id) as { error: string }).error).toMatch(/timeout after 5s/);
  });

  it('cancel stops a running run without retry or failure count', async () => {
    manifests = [mk('a', { retry: { limit: 2, interval_sec: 1, jitter: 0 } })];
    const e = engine();
    const r = e.enqueue('a', 'manual', opts);
    await e.cancel(r.id, 'admin');
    expect(status(r.id)).toBe('cancelled');
    expect(db.prepare("SELECT COUNT(*) AS n FROM runs WHERE trigger = 'retry'").get()).toEqual({ n: 0 });
  });

  it('records events from the script', () => {
    manifests = [mk('a')];
    engine().enqueue('a', 'manual', opts);
    fakes[0]!.opts.onEvent({ type: 'summary', text: 'ok' });
    expect(db.prepare('SELECT type FROM run_events').all()).toEqual([{ type: 'summary' }]);
  });
});

describe('engine with real processes', () => {
  it('kill switch kills the whole process tree and the run ends cancelled', async () => {
    const script = join(import.meta.dirname, 'fixtures', 'scripts', 'spawn-child.mjs');
    const pidFile = join(dir, 'grand.pid');
    manifests = [mk('a', { command: process.execPath, args: [script, pidFile], timeout_sec: 30 })];
    const config = { dataDir: join(dir, 'data'), automationsDir: '', documentsDir: join(dir, 'docs'), port: 1, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
    const e = new Engine({ db, config, manifests: () => manifests, now: () => new Date(), start: startProcess, newId: () => `real${++seq}` });
    const r = e.enqueue('a', 'manual', opts);
    for (let i = 0; i < 100 && !existsSync(pidFile); i++) await new Promise((res) => setTimeout(res, 50));
    const grandPid = Number(readFileSync(pidFile, 'utf8'));
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    expect(alive(grandPid)).toBe(true);
    await e.engageKillSwitch('test', 'admin');
    await e.onIdle();
    expect(status(r.id)).toBe('cancelled');
    let gone = false;
    for (let i = 0; i < 40 && !gone; i++) {
      gone = !alive(grandPid);
      if (!gone) await new Promise((res) => setTimeout(res, 100));
    }
    expect(gone).toBe(true);
  }, 20000);
});

describe('engine shutdown', () => {
  it('beginShutdown stops new work: running run cancelled, queued run never starts, enqueue refused', async () => {
    manifests = [mk('a', { overlap: 'queue' })];
    const e = engine();
    const r1 = e.enqueue('a', 'manual', opts);
    const r2 = e.enqueue('a', 'manual', opts);
    expect(status(r1.id)).toBe('running');
    expect(status(r2.id)).toBe('queued');
    e.beginShutdown();
    await e.cancel(r1.id, 'service-shutdown');
    await tick();
    expect(status(r1.id)).toBe('cancelled');
    expect(status(r2.id)).toBe('queued');
    expect(fakes).toHaveLength(1);
    expect(() => e.enqueue('a', 'manual', opts)).toThrow(/shutting down/);
    e.pump();
    expect(fakes).toHaveLength(1);
  });
});

describe('engine with an automation that became invalid', () => {
  it('queued retry stays queued (automation_invalid) and runs once the manifest is valid again', async () => {
    manifests = [mk('a', { retry: { limit: 1, interval_sec: 60, jitter: 0 } })];
    const e = engine();
    const r1 = e.enqueue('a', 'manual', opts);
    fakes[0]!.finish({ exitCode: 1 });
    await tick();
    const retry = db.prepare("SELECT id, not_before FROM runs WHERE status = 'queued'").get() as { id: string; not_before: string };
    expect(retry.not_before).toBeTruthy();
    expect(r1.id).not.toBe(retry.id);
    // yaml partido durante um ciclo: a automação desaparece da lista mas está em loadErrors
    const saved = manifests;
    manifests = [];
    unavailable = ['a'];
    clock += 120_000;
    e.pump();
    expect(status(retry.id)).toBe('queued');
    expect(e.queueInfo().find((q) => q.runId === retry.id)?.reason).toEqual({ code: 'automation_invalid' });
    // yaml corrigido
    manifests = saved;
    unavailable = [];
    e.pump();
    await tick();
    expect(status(retry.id)).toBe('running');
  });

  it('an automation that really vanished (not in loadErrors) still cancels its queued runs', () => {
    manifests = [mk('a', { overlap: 'queue' })];
    const e = engine();
    e.enqueue('a', 'manual', opts);
    const q = e.enqueue('a', 'manual', opts);
    manifests = [];
    e.pump();
    expect(status(q.id)).toBe('cancelled');
  });
});

describe('engine failure reason', () => {
  it('a failed run keeps the first stderr line next to the exit code', async () => {
    manifests = [mk('a')];
    const e = engine();
    const r = e.enqueue('a', 'manual', opts);
    fakes[0]!.finish({ exitCode: 2, stderrLine: 'Traceback: no such file x.csv' });
    await tick();
    expect(db.prepare('SELECT error FROM runs WHERE id = ?').get(r.id)).toEqual({ error: 'exit code 2: Traceback: no such file x.csv' });
  });
});
