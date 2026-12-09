import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import type { Manifest } from '../src/manifest/schema.js';
import type { AppConfig } from '../src/config.js';
import { startProcess, type HeyEvent, type RunHandle, type RunProcessOptions, type RunProcessResult } from '../src/runner/process.js';
import { createServices, type Services } from '../src/services/index.js';
import { createApp } from '../src/api/app.js';
import { createToken, createUser } from '../src/api/auth.js';
import type { Hono } from 'hono';

let dir: string;
let db: Db;
let manifests: Manifest[];
let opts: RunProcessOptions[];
let finishers: ((r?: Partial<RunProcessResult>) => void)[];
let engine: Engine;
let svc: Services;
let app: Hono<any>;
let config: AppConfig;
let seq: number;

const mk = (id: string): Manifest => ({
  id, name: id, description: id, kind: 'script', command: 'node', args: [], cwd: dir, env: {}, external: false,
  triggers: [], sends_external: false, mode: 'draft_only', auto_confirmed: false, timeout_sec: 30,
  retry: { limit: 0, interval_sec: 60, jitter: 0 }, concurrency: 1, overlap: 'skip', locks: [],
  since: { max_window_hours: null }, catchup_window_hours: 24,
});

function fakeStart(o: RunProcessOptions): RunHandle {
  let resolve!: (r: RunProcessResult) => void;
  const result = new Promise<RunProcessResult>((r) => (resolve = r));
  opts.push(o);
  finishers.push((r = {}) => resolve({ exitCode: 0, timedOut: false, cancelled: false, truncated: false, durationMs: 1, ...r }));
  return { pid: 1, result, async cancel() { resolve({ exitCode: 1, timedOut: false, cancelled: true, truncated: false, durationMs: 1 }); await result; } };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-events-'));
  db = openDb(':memory:');
  migrate(db);
  manifests = [mk('a')];
  opts = [];
  finishers = [];
  seq = 0;
  config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 4747, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
  engine = new Engine({ db, config, manifests: () => manifests, now: () => new Date('2026-06-01T10:00:00Z'), start: fakeStart, newId: () => `run${++seq}` });
  svc = createServices({ db, config, engine, manifests: () => manifests, now: () => new Date('2026-06-01T10:00:00Z') });
  app = createApp({ services: svc, engine, db, config, now: () => new Date('2026-06-01T10:00:00Z') });
  await createUser(db, 'admin', 'correct horse battery staple');
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const count = (id: string) => (db.prepare('SELECT COUNT(*) AS n FROM run_events WHERE run_id = ?').get(id) as { n: number }).n;
const progress = (i: number): HeyEvent => ({ type: 'progress', pct: i % 100, message: `step ${i}` });

describe('events are bounded per run', () => {
  it('a 5000-event flood keeps at most 500 events, the latest progress, and every summary/output', () => {
    const run = engine.enqueue('a', 'manual', { actor: 't' });
    const emit = opts[0]!.onEvent;
    emit({ type: 'summary', text: 'early summary' });
    emit({ type: 'output', kind: 'report', path: 'C:\\x\\r.pdf', title: 'early output' });
    for (let i = 0; i < 5000; i++) emit(progress(i));
    emit({ type: 'output', kind: 'link', url: 'https://example.test', title: 'late output' });
    emit({ type: 'summary', text: 'final summary' });
    expect(count(run.id)).toBeLessThanOrEqual(500);
    const stored = (db.prepare('SELECT payload FROM run_events WHERE run_id = ? ORDER BY id').all(run.id) as { payload: string }[]).map((r) => JSON.parse(r.payload) as HeyEvent);
    const summaries = stored.filter((e) => e.type === 'summary');
    expect(summaries.at(-1)).toEqual({ type: 'summary', text: 'final summary' });
    expect(stored.filter((e) => e.type === 'output').map((e) => (e as { title: string }).title)).toEqual(['early output', 'late output']);
    const lastProgress = stored.filter((e) => e.type === 'progress').at(-1) as { message: string };
    expect(lastProgress.message).toBe('step 4999');
  });

  it('caps each event field at 1 KB', () => {
    const run = engine.enqueue('a', 'manual', { actor: 't' });
    const big = 'x'.repeat(100_000);
    opts[0]!.onEvent({ type: 'progress', message: big });
    opts[0]!.onEvent({ type: 'summary', text: big });
    opts[0]!.onEvent({ type: 'output', kind: 'file', path: big, url: big, title: big });
    const rows = db.prepare('SELECT payload FROM run_events WHERE run_id = ?').all(run.id) as { payload: string }[];
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      const e = JSON.parse(r.payload) as Record<string, unknown>;
      for (const v of Object.values(e)) if (typeof v === 'string') expect(v.length).toBeLessThanOrEqual(1024);
      expect(r.payload.length).toBeLessThan(4096);
    }
  });
});

describe('events pagination', () => {
  function flood(n: number): string {
    const run = engine.enqueue('a', 'manual', { actor: 't' });
    opts[0]!.onEvent({ type: 'output', kind: 'report', path: 'C:\\r.pdf', title: 'report' });
    for (let i = 0; i < n; i++) opts[0]!.onEvent(progress(i));
    return run.id;
  }
  it('service: default is the last 200 plus earlier outputs, with total; limit/offset page explicitly', () => {
    const id = flood(450);
    const d = svc.runs.get(id)!;
    expect(d.eventsTotal).toBe(451);
    expect(d.events.length).toBeLessThanOrEqual(201);
    expect(d.events[0]).toMatchObject({ type: 'output', title: 'report' });
    expect((d.events.at(-1) as { message: string }).message).toBe('step 449');
    const p = svc.runs.get(id, { limit: 10, offset: 5 })!;
    expect(p.events).toHaveLength(10);
    expect(p.eventsOffset).toBe(5);
    expect((p.events[0] as { message: string }).message).toBe('step 4');
    expect(svc.runs.get(id, { limit: 10, offset: 10_000 })!.events).toEqual([]);
  });
  it('API: GET /api/runs/:id returns eventsTotal and honours eventsLimit/eventsOffset', async () => {
    const id = flood(450);
    const token = (await createToken(db, 't', ['read'], new Date('2026-06-01T10:00:00Z'))).token;
    const h = { host: '127.0.0.1:4747', authorization: `Bearer ${token}` };
    const r1 = await (await app.request(`/api/runs/${id}`, { headers: h })).json() as { events: unknown[]; eventsTotal: number };
    expect(r1.eventsTotal).toBe(451);
    expect(r1.events.length).toBeLessThanOrEqual(201);
    const r2 = await (await app.request(`/api/runs/${id}?eventsLimit=5&eventsOffset=0`, { headers: h })).json() as { events: unknown[]; eventsOffset: number };
    expect(r2.events).toHaveLength(5);
    expect(r2.eventsOffset).toBe(0);
    expect((await app.request(`/api/runs/${id}?eventsLimit=100000`, { headers: h })).status).toBe(400);
  });
});

describe('process stops parsing events after the log truncation point', () => {
  it('events printed after maxLogBytes was hit are ignored', async () => {
    const f = join(dir, 'late.mjs');
    writeFileSync(f, [
      "console.log('::heyauto::{\"type\":\"summary\",\"text\":\"before\"}');",
      "console.log('a'.repeat(5000));",
      "console.log('::heyauto::{\"type\":\"summary\",\"text\":\"after\"}');",
    ].join('\n'));
    const seen: HeyEvent[] = [];
    const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
    const r = await startProcess({ command: process.execPath, args: [f], cwd: dir, env, timeoutSec: 10, logFile: join(dir, 'l.log'), maxLogBytes: 1000, onEvent: (e) => seen.push(e) }).result;
    expect(r.truncated).toBe(true);
    expect(seen).toEqual([{ type: 'summary', text: 'before' }]);
  });
});
