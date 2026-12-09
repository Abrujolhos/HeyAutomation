import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import type { Manifest } from '../src/manifest/schema.js';
import type { RunHandle, RunProcessOptions, RunProcessResult } from '../src/runner/process.js';
import type { AppConfig } from '../src/config.js';
import { createSecretResolver, type SecretResolver } from '../src/secrets/resolver.js';
import type { SecretProvider } from '../src/secrets/types.js';

interface Fake { opts: RunProcessOptions; finish: (r?: Partial<RunProcessResult>) => void }
let dir: string;
let db: Db;
let manifests: Manifest[];
let fakes: Fake[];
let seq: number;
let resolver: SecretResolver;
let data: Record<string, string>;
let gate: Promise<void> | undefined;
const A = 'api-key-value-AAAA1111';
const B = 'other-secret-BBBB2222';

const mk = (id: string, over: Partial<Manifest> = {}): Manifest => ({
  id, name: id, description: id, kind: 'script', command: 'node', args: [], cwd: dir, env: {}, external: false,
  triggers: [], sends_external: false, mode: 'draft_only', auto_confirmed: false, timeout_sec: 30,
  retry: { limit: 0, interval_sec: 60, jitter: 0 }, concurrency: 1, overlap: 'skip', locks: [],
  since: { max_window_hours: null }, catchup_window_hours: 24, ...over,
});
function fakeStart(o: RunProcessOptions): RunHandle {
  let resolve!: (r: RunProcessResult) => void;
  const result = new Promise<RunProcessResult>((r) => (resolve = r));
  const f: Fake = { opts: o, finish: (r = {}) => resolve({ exitCode: 0, timedOut: false, cancelled: false, truncated: false, durationMs: 1, ...r }) };
  fakes.push(f);
  return { pid: 1, result, async cancel() { f.finish({ exitCode: 1, cancelled: true }); await result; } };
}
const provider: SecretProvider = {
  name: 'wincred',
  async get(ref) {
    if (gate) await gate;
    const v = data[ref];
    if (v === undefined) throw new Error('missing');
    return v;
  },
};
function engine(withResolver = true): Engine {
  const config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 1, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
  return new Engine({
    db, config, manifests: () => manifests, now: () => new Date('2026-06-01T10:00:00Z'), start: fakeStart, newId: () => `run${++seq}`,
    ...(withResolver ? { secrets: resolver } : {}),
  });
}
const row = (id: string) => db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as { status: string; error: string | null };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const opts = { actor: 'test' };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-engsec-'));
  db = openDb(':memory:');
  migrate(db);
  manifests = []; fakes = []; seq = 0; gate = undefined;
  data = { a: A, b: B };
  resolver = createSecretResolver({ providers: { wincred: provider } });
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

describe('engine secrets: internal failure while starting', () => {
  it('a failure in recordPid does not reject unhandled: run fails, child is cancelled, lease released', async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown): void => { unhandled.push(e); };
    process.on('unhandledRejection', on);
    const orig = db.prepare.bind(db);
    const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (sql.includes('SET pid = ?')) throw new Error('disk exploded');
      return orig(sql);
    }) as typeof db.prepare);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      manifests = [mk('s', { secrets: { K: 'wincred:a' } })];
      const e = engine();
      const run = e.enqueue('s', 'manual', opts);
      await settle();
      await e.onIdle();
      spy.mockRestore();
      expect(unhandled).toEqual([]);
      const r = row(run.id);
      expect(r.status).toBe('failed');
      expect(r.error ?? '').not.toContain(A);
      expect(resolver.cacheSize()).toBe(0);
      expect(err).toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', on);
      spy.mockRestore();
      err.mockRestore();
    }
  });
});

describe('engine secrets: recordPid failure must wait for the child tree to die', () => {
  it('the slot is held until cancel() resolves; the child is really cancelled (marker) before the run is settled', async () => {
    const orig = db.prepare.bind(db);
    const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (sql.includes('SET pid = ?')) throw new Error('disk exploded');
      return orig(sql);
    }) as typeof db.prepare);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const events: string[] = [];
    let releaseKill!: () => void;
    const killed = new Promise<void>((r) => { releaseKill = r; });
    let alive = true; // o "processo" só morre quando o teste deixa (cancel demora)
    const slowStart = (o: RunProcessOptions): RunHandle => {
      let resolve!: (r: RunProcessResult) => void;
      const result = new Promise<RunProcessResult>((r) => (resolve = r));
      fakes.push({ opts: o, finish: (r = {}) => resolve({ exitCode: 0, timedOut: false, cancelled: false, truncated: false, durationMs: 1, ...r }) });
      return {
        pid: 1, result,
        async cancel(reason: string) {
          events.push(`cancel:${reason}`);
          await killed;
          alive = false;
          events.push('dead');
          resolve({ exitCode: 1, timedOut: false, cancelled: true, truncated: false, durationMs: 1 });
          await result;
        },
      };
    };
    try {
      manifests = [mk('s', { secrets: { K: 'wincred:a' } })];
      const config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 1, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
      const e = new Engine({ db, config, manifests: () => manifests, now: () => new Date('2026-06-01T10:00:00Z'), start: slowStart, newId: () => `run${++seq}`, secrets: resolver });
      const run = e.enqueue('s', 'manual', opts);
      await settle();
      spy.mockRestore();
      // cancel foi pedido, mas o filho ainda não morreu: a vaga continua ocupada (nada de libertar antes de a árvore morrer)
      expect(events).toEqual(['cancel:internal error']);
      expect(alive).toBe(true);
      let idle = false;
      void e.onIdle().then(() => { idle = true; });
      await settle();
      expect(idle).toBe(false);
      releaseKill();
      await e.onIdle();
      expect(alive).toBe(false);
      expect(events).toEqual(['cancel:internal error', 'dead']);
      expect(row(run.id).status).toBe('failed');
      expect(resolver.cacheSize()).toBe(0);
    } finally {
      releaseKill();
      spy.mockRestore();
      err.mockRestore();
    }
  });
});

describe('engine secrets', () => {
  it('passes secrets to the child env; order: process env < manifest env < secrets < HEYAUTO_* contract', async () => {
    process.env.SEC_INHERITED = 'from-process';
    process.env.SEC_SHARED = 'from-process';
    try {
      manifests = [mk('s', { env: { PLAIN: 'p', SEC_SHARED: 'from-manifest' }, secrets: { SEC_SHARED: 'wincred:a', API_KEY: 'wincred:b', HEYAUTO_RUN_ID: 'wincred:a', HEYAUTO_MODE: 'wincred:a' } })];
      const e = engine();
      const run = e.enqueue('s', 'manual', opts);
      await settle();
      expect(fakes).toHaveLength(1);
      const env = fakes[0]!.opts.env;
      expect(env.SEC_SHARED).toBe(A);       // o segredo vence process.env e env do manifesto
      expect(env.API_KEY).toBe(B);
      expect(env.PLAIN).toBe('p');
      expect(env.SEC_INHERITED).toBe('from-process');
      expect(env.HEYAUTO_RUN_ID).toBe(run.id); // o contrato ganha sempre
      expect(env.HEYAUTO_MODE).toBe('live'); // não envia para fora: live; o segredo HEYAUTO_MODE não o altera
      fakes[0]!.finish();
      await e.onIdle();
      expect(row(run.id).status).toBe('succeeded');
    } finally {
      delete process.env.SEC_INHERITED; delete process.env.SEC_SHARED;
    }
  });

  it('gives the runner the values to mask, never puts them in args', async () => {
    manifests = [mk('s', { args: ['--x'], secrets: { K1: 'wincred:a', K2: 'wincred:b' } })];
    const e = engine();
    e.enqueue('s', 'manual', opts);
    await settle();
    expect([...(fakes[0]!.opts.maskValues ?? [])].sort()).toEqual([A, B].sort());
    expect(fakes[0]!.opts.args).toEqual(['--x']);
  });

  it('fails closed: secret_unavailable:<ENV>, the child never starts, no value or ref in the error', async () => {
    manifests = [mk('s', { secrets: { OK_ONE: 'wincred:a', MISSING_ONE: 'wincred:nope-ref' } })];
    const e = engine();
    const run = e.enqueue('s', 'manual', opts);
    await settle();
    expect(fakes).toHaveLength(0);
    const r = row(run.id);
    expect(r.status).toBe('failed');
    expect(r.error).toBe('secret_unavailable:MISSING_ONE');
    expect(r.error).not.toContain('nope-ref');
    expect(resolver.cacheSize()).toBe(0);
  });

  it('fails closed when the engine has no resolver', async () => {
    manifests = [mk('s', { secrets: { K: 'wincred:a' } })];
    const e = engine(false);
    const run = e.enqueue('s', 'manual', opts);
    await settle();
    expect(fakes).toHaveLength(0);
    expect(row(run.id).error).toBe('secret_unavailable:K');
  });

  it('clears the cache at the end of the run (success, failure and cancel)', async () => {
    manifests = [mk('s', { secrets: { K: 'wincred:a' } })];
    const e = engine();
    e.enqueue('s', 'manual', opts);
    await settle();
    expect(resolver.cacheSize()).toBe(1);
    fakes[0]!.finish({ exitCode: 3 });
    await e.onIdle();
    expect(resolver.cacheSize()).toBe(0);
    const run2 = e.enqueue('s', 'manual', opts);
    await settle();
    expect(resolver.cacheSize()).toBe(1);
    await e.cancel(run2.id, 'test');
    await e.onIdle();
    expect(resolver.cacheSize()).toBe(0);
    expect(row(run2.id).status).toBe('cancelled');
  });

  it('a run cancelled while secrets are still resolving never starts the child', async () => {
    let open!: () => void;
    gate = new Promise<void>((r) => (open = r));
    manifests = [mk('s', { secrets: { K: 'wincred:a' } })];
    const e = engine();
    const run = e.enqueue('s', 'manual', opts);
    await settle();
    expect(row(run.id).status).toBe('running');
    const cancelled = e.cancel(run.id, 'test');
    open();
    await cancelled;
    await e.onIdle();
    expect(fakes).toHaveLength(0);
    expect(row(run.id).status).toBe('cancelled');
    expect(resolver.cacheSize()).toBe(0);
  });

  it('a run waiting for secrets counts as running (no overlap, no second start)', async () => {
    let open!: () => void;
    gate = new Promise<void>((r) => (open = r));
    manifests = [mk('s', { secrets: { K: 'wincred:a' } })];
    const e = engine();
    e.enqueue('s', 'manual', opts);
    const second = e.enqueue('s', 'manual', opts);
    await settle();
    expect(second.status).toBe('skipped');
    open();
    await settle();
    expect(fakes).toHaveLength(1);
  });

  it('masks the value in the stored error even if the runner leaked it', async () => {
    manifests = [mk('s', { secrets: { K: 'wincred:a' } })];
    const e = engine();
    const run = e.enqueue('s', 'manual', opts);
    await settle();
    fakes[0]!.finish({ exitCode: 2, stderrLine: `boom using ${A}` });
    await e.onIdle();
    expect(row(run.id).error).toBe('exit code 2: boom using ***');
  });

  it('automations without secrets start synchronously, as before', () => {
    manifests = [mk('plain')];
    const e = engine();
    e.enqueue('plain', 'manual', opts);
    expect(fakes).toHaveLength(1);
    expect(fakes[0]!.opts.maskValues ?? []).toEqual([]);
  });

  it('retry after a secret failure follows the manifest retry policy', async () => {
    manifests = [mk('s', { secrets: { K: 'wincred:zzz' }, retry: { limit: 1, interval_sec: 0, jitter: 0 } })];
    const e = engine();
    e.enqueue('s', 'manual', opts);
    await settle();
    const rows = db.prepare('SELECT trigger, status, error FROM runs ORDER BY rowid').all() as { trigger: string; status: string; error: string | null }[];
    expect(rows[0]).toMatchObject({ status: 'failed', error: 'secret_unavailable:K' });
    expect(rows[1]?.trigger).toBe('retry');
  });
});
