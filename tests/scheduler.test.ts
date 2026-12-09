import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import type { Manifest } from '../src/manifest/schema.js';
import type { RunHandle, RunProcessOptions, RunProcessResult } from '../src/runner/process.js';
import type { AppConfig } from '../src/config.js';
import { Scheduler } from '../src/scheduler/scheduler.js';
import { computeSince } from '../src/scheduler/since.js';

let dir: string;
let db: Db;
let clock: number;
let manifests: Manifest[];
let seq: number;
let lastSuccess: Map<string, Date>;
let engine: Engine;
let sched: Scheduler;
let unavailable: string[] = [];

const D = (s: string) => new Date(s);
const H = 3_600_000;

const mk = (id: string, over: Partial<Manifest> = {}): Manifest => ({
  id, name: id, description: id, kind: 'script', command: 'node', args: [], cwd: dir, env: {}, external: false,
  triggers: [], sends_external: false, mode: 'draft_only', auto_confirmed: false, timeout_sec: 30,
  retry: { limit: 0, interval_sec: 60, jitter: 0 }, concurrency: 1, overlap: 'queue', locks: [],
  since: { max_window_hours: null }, catchup_window_hours: 24, ...over,
});

// o processo nunca termina: as linhas ficam em queued/running e contam-se por trigger
function fakeStart(_o: RunProcessOptions): RunHandle {
  let resolve!: (r: RunProcessResult) => void;
  const result = new Promise<RunProcessResult>((r) => (resolve = r));
  return {
    pid: 1,
    result,
    async cancel() { resolve({ exitCode: 1, timedOut: false, cancelled: true, truncated: false, durationMs: 1 }); await result; },
  };
}

const set = (iso: string) => { clock = Date.parse(iso); };
const rows = (id?: string) => db.prepare(
  `SELECT trigger, status, since, scheduled_for, error FROM runs ${id ? 'WHERE automation_id = ?' : ''} ORDER BY rowid`,
).all(...(id ? [id] : [])) as { trigger: string; status: string; since: string | null; scheduled_for: string | null; error: string | null }[];
const count = (id: string, trigger: string) => rows(id).filter((r) => r.trigger === trigger).length;
const sch = (cron: string, tz?: string) => ({ type: 'schedule' as const, cron, ...(tz ? { tz } : {}) });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-sched-'));
  db = openDb(':memory:');
  migrate(db);
  clock = Date.parse('2026-06-01T00:00:00Z');
  manifests = [];
  seq = 0;
  lastSuccess = new Map();
  const config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 1, tz: 'Europe/Lisbon', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
  engine = new Engine({ db, config, manifests: () => manifests, now: () => new Date(clock), start: fakeStart, newId: () => `run${++seq}` });
  sched = new Scheduler({
    engine, manifests: () => manifests, now: () => new Date(clock),
    state: (id) => ({ lastSuccessAt: lastSuccess.get(id) ?? null }),
    getSetting: (k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | undefined)?.value ?? null,
    setSetting: (k, v) => { db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v); },
    unavailable: () => unavailable,
    tz: 'Europe/Lisbon',
  });
  unavailable = [];
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('computeSince', () => {
  const now = D('2026-06-03T12:00:00Z');
  it('caps at max_window_hours and returns last success otherwise', () => {
    expect(computeSince({ lastSuccessAt: D('2026-06-03T00:00:00Z'), maxWindowHours: 48, now })).toEqual(D('2026-06-03T00:00:00Z'));
    expect(computeSince({ lastSuccessAt: D('2026-05-20T00:00:00Z'), maxWindowHours: 48, now })).toEqual(D('2026-06-01T12:00:00Z'));
    expect(computeSince({ lastSuccessAt: D('2026-05-20T00:00:00Z'), maxWindowHours: null, now })).toEqual(D('2026-05-20T00:00:00Z'));
  });
  it('no success: cap gives now - cap, no cap gives null', () => {
    expect(computeSince({ lastSuccessAt: null, maxWindowHours: 48, now })).toEqual(D('2026-06-01T12:00:00Z'));
    expect(computeSince({ lastSuccessAt: null, maxWindowHours: null, now })).toBeNull();
  });
});

describe('Scheduler', () => {
  it('fires once at 12:00 Lisbon (daily, 48h window)', () => {
    manifests = [mk('daily', { triggers: [sch('0 12 * * *')], since: { max_window_hours: 48 }, catchup_window_hours: 48 })];
    lastSuccess.set('daily', D('2026-05-31T11:00:00Z'));
    set('2026-06-01T10:00:00Z'); sched.tick(new Date(clock)); // baseline
    set('2026-06-01T10:59:59Z'); sched.tick(new Date(clock));
    expect(rows('daily')).toHaveLength(0);
    set('2026-06-01T11:00:01Z'); sched.tick(new Date(clock)); // 12:00 Lisbon (WEST) = 11:00Z
    set('2026-06-01T11:00:30Z'); sched.tick(new Date(clock));
    set('2026-06-01T13:00:00Z'); sched.tick(new Date(clock));
    const r = rows('daily');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ trigger: 'schedule', scheduled_for: '2026-06-01T11:00:00.000Z' });
    expect(r[0]?.since).toBe('2026-05-31T11:00:00.000Z'); // último sucesso, dentro do teto de 48h
  });

  it('since window is capped by max_window_hours on the run', () => {
    manifests = [mk('daily', { triggers: [sch('0 12 * * *')], since: { max_window_hours: 48 } })];
    lastSuccess.set('daily', D('2026-05-01T00:00:00Z'));
    set('2026-06-01T10:00:00Z'); sched.tick(new Date(clock));
    set('2026-06-01T11:00:01Z'); sched.tick(new Date(clock));
    expect(rows('daily')[0]?.since).toBe('2026-05-30T11:00:01.000Z');
  });

  it('weekly Monday 10:00 uses window 168h', () => {
    manifests = [mk('weekly', { triggers: [sch('0 10 * * 1')], since: { max_window_hours: 168 }, catchup_window_hours: 168 })];
    set('2026-06-01T08:00:00Z'); // segunda 09:00 Lisbon
    sched.tick(new Date(clock));
    set('2026-06-01T09:00:05Z'); // 10:00 Lisbon
    sched.tick(new Date(clock));
    const r = rows('weekly');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ trigger: 'schedule', scheduled_for: '2026-06-01T09:00:00.000Z' });
    expect(r[0]?.since).toBe('2026-05-25T09:00:05.000Z'); // sem sucesso: agora - 168h
    expect(sched.nextRun('weekly', new Date(clock))).toEqual(D('2026-06-08T09:00:00.000Z'));
  });

  it('collapses several missed slots into one catchup run', () => {
    manifests = [mk('daily', { triggers: [sch('0 12 * * *')], catchup_window_hours: 96, since: { max_window_hours: 96 } })];
    lastSuccess.set('daily', D('2026-06-01T11:00:00Z'));
    set('2026-06-01T12:00:00Z'); sched.tick(new Date(clock));
    set('2026-06-05T09:00:00Z'); sched.onBoot(new Date(clock)); // PC desligado 3 slots (2,3,4 jun)
    const r = rows('daily');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ trigger: 'catchup', status: expect.stringMatching(/queued|running/), scheduled_for: '2026-06-04T11:00:00.000Z' });
    expect(r[0]?.since).toBe('2026-06-01T11:00:00.000Z');
  });

  it('marks a slot outside catchup window as missed', () => {
    manifests = [mk('daily', { triggers: [sch('0 12 * * *')], catchup_window_hours: 24 })];
    set('2026-06-01T12:00:00Z'); sched.tick(new Date(clock));
    set('2026-06-04T20:00:00Z'); sched.onBoot(new Date(clock)); // slots 2,3,4 jun; só o de 4 jun (9h antes) está na janela
    const r = rows('daily');
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ trigger: 'schedule', status: 'missed', scheduled_for: '2026-06-03T11:00:00.000Z' });
    expect(r[0]?.error).toMatch(/2 scheduled slot/);
    expect(r[1]).toMatchObject({ trigger: 'catchup', scheduled_for: '2026-06-04T11:00:00.000Z' });
    // tudo fora da janela: só missed, nada novo na fila
    set('2026-06-10T20:00:00Z'); sched.tick(new Date(clock));
    const r2 = rows('daily');
    expect(r2).toHaveLength(4); // 5..9 jun => missed (5 slots fora) + 10 jun 11:00Z dentro da janela => catchup
    expect(r2[2]).toMatchObject({ status: 'missed' });
    expect(r2[2]?.error).toMatch(/5 scheduled slot/);
  });

  it('minute cron down 7 days with a 24h window: one catchup for the latest slot plus a missed row', () => {
    manifests = [mk('m', { triggers: [sch('* * * * *')], catchup_window_hours: 24 })];
    set('2026-06-01T00:00:00Z'); sched.tick(new Date(clock));
    set('2026-06-08T00:00:00Z'); sched.onBoot(new Date(clock));
    const r = rows('m');
    expect(r.filter((x) => x.trigger === 'catchup' && x.status !== 'missed')).toHaveLength(1);
    expect(r.find((x) => x.trigger === 'catchup')?.scheduled_for).toBe('2026-06-08T00:00:00.000Z');
    const missed = r.filter((x) => x.status === 'missed');
    expect(missed).toHaveLength(1);
    expect(missed[0]?.scheduled_for).toBe('2026-06-06T23:59:00.000Z'); // último slot fora da janela
    expect(missed[0]?.error).toMatch(/\d+\+? scheduled slot/);
  });

  it('minute cron down 4 days: catchup scheduled_for is the latest slot, not the oldest', () => {
    manifests = [mk('m', { triggers: [sch('* * * * *')], catchup_window_hours: 24 })];
    set('2026-06-01T00:00:00Z'); sched.tick(new Date(clock));
    set('2026-06-05T00:00:00Z'); sched.tick(new Date(clock));
    const c = rows('m').find((x) => x.trigger === 'catchup');
    expect(c?.scheduled_for).toBe('2026-06-05T00:00:00.000Z');
    expect(rows('m').filter((x) => x.status === 'missed')).toHaveLength(1);
  });

  it('catchup_window_hours 0 still fires an on-time slot as schedule, never missed', () => {
    manifests = [mk('z', { triggers: [sch('0 12 * * *')], catchup_window_hours: 0 })];
    set('2026-06-01T10:59:30Z'); sched.tick(new Date(clock));
    set('2026-06-01T11:00:00.400Z'); sched.tick(new Date(clock));
    expect(rows('z').map((x) => [x.trigger, x.status])).toEqual([['schedule', expect.stringMatching(/queued|running/)]]);
  });

  it('a single slot missed during an outage is a catchup, not a schedule', () => {
    manifests = [mk('d', { triggers: [sch('0 12 * * *')] })]; // 12:00 Lisbon = 11:00Z
    set('2026-06-01T10:00:00Z'); sched.tick(new Date(clock));
    set('2026-06-01T12:00:00Z'); sched.onBoot(new Date(clock)); // serviço voltou 1h depois do slot
    expect(rows('d')).toHaveLength(1);
    expect(rows('d')[0]).toMatchObject({ trigger: 'catchup', scheduled_for: '2026-06-01T11:00:00.000Z' });
  });

  it('at_boot runs once per local day', () => {
    manifests = [mk('boot', { triggers: [{ type: 'at_boot' }] })];
    set('2026-06-01T08:00:00Z'); sched.onBoot(new Date(clock));
    set('2026-06-01T15:00:00Z'); sched.onBoot(new Date(clock));
    expect(count('boot', 'at_boot')).toBe(1);
    set('2026-06-02T08:00:00Z'); sched.onBoot(new Date(clock));
    expect(count('boot', 'at_boot')).toBe(2);
    // tick nunca dispara at_boot
    set('2026-06-03T08:00:00Z'); sched.tick(new Date(clock));
    expect(count('boot', 'at_boot')).toBe(2);
  });

  it('at_boot local day follows Lisbon, not UTC', () => {
    manifests = [mk('boot', { triggers: [{ type: 'at_boot' }] })];
    set('2026-06-01T22:30:00Z'); sched.onBoot(new Date(clock)); // 23:30 Lisbon, dia 1
    set('2026-06-01T23:30:00Z'); sched.onBoot(new Date(clock)); // 00:30 Lisbon, dia 2
    expect(count('boot', 'at_boot')).toBe(2);
  });

  it('manual-only automation is never scheduled and has no nextRun', () => {
    manifests = [mk('man', { triggers: [{ type: 'manual' }] })];
    set('2026-06-01T00:00:00Z'); sched.onBoot(new Date(clock));
    set('2026-06-30T00:00:00Z'); sched.onBoot(new Date(clock));
    expect(rows('man')).toHaveLength(0);
    expect(sched.nextRun('man', new Date(clock))).toBeNull();
    expect(sched.nextRun('nope', new Date(clock))).toBeNull();
  });

  it('paused automation and engaged kill switch do not fire', async () => {
    manifests = [mk('a', { triggers: [sch('0 12 * * *')] }), mk('b', { triggers: [sch('0 12 * * *'), { type: 'at_boot' }] })];
    set('2026-06-01T00:00:00Z'); sched.tick(new Date(clock));
    engine.pause('a', 'test');
    set('2026-06-01T11:00:05Z'); sched.tick(new Date(clock));
    expect(rows('a')).toHaveLength(0);
    expect(rows('b')).toHaveLength(1);
    await engine.engageKillSwitch('stop', 'test');
    const before = rows().length;
    set('2026-06-02T11:00:05Z'); sched.tick(new Date(clock));
    sched.onBoot(new Date(clock));
    expect(rows()).toHaveLength(before);
    // retomar não dispara slots perdidos durante a pausa
    engine.releaseKillSwitch('test'); engine.resume('a', 'test');
    set('2026-06-02T11:30:00Z'); sched.tick(new Date(clock));
    expect(rows('a')).toHaveLength(0);
  });

  it.each([
    ['2026-03-29', '2026-03-28T12:00:00Z', '2026-03-29T12:00:00Z'],
    ['2026-10-25', '2026-10-24T12:00:00Z', '2026-10-25T12:00:00Z'],
  ])('DST: "30 1 * * *" fires exactly once on %s (Europe/Lisbon)', (_day, start, end) => {
    manifests = [mk('dst', { triggers: [sch('30 1 * * *', 'Europe/Lisbon')], catchup_window_hours: 2 })];
    set(start); sched.tick(new Date(clock));
    for (let t = Date.parse(start); t <= Date.parse(end); t += 60_000) { clock = t; sched.tick(new Date(clock)); }
    const day = _day;
    const fired = rows('dst').filter((r) => r.scheduled_for?.startsWith(day));
    expect(fired).toHaveLength(1);
    expect(rows('dst').filter((r) => r.status === 'missed')).toHaveLength(0);
    // um por dia no total (28->29 ou 24->25 e dia seguinte à hora local)
    expect(rows('dst').length).toBeLessThanOrEqual(2);
  });

  it('DST: crossing the change day with one catchup tick does not skip or double-fire', () => {
    manifests = [mk('dst', { triggers: [sch('30 1 * * *')], catchup_window_hours: 72 })];
    set('2026-03-27T12:00:00Z'); sched.tick(new Date(clock));
    set('2026-03-30T12:00:00Z'); sched.tick(new Date(clock)); // slots 28 (01:30Z), 29 (01:00Z), 30 (00:30Z)
    const r = rows('dst');
    expect(r).toHaveLength(1);
    expect(r[0]?.trigger).toBe('catchup');
    expect(sched.nextRun('dst', D('2026-03-28T12:00:00Z'))).toEqual(D('2026-03-29T01:00:00.000Z'));
    expect(sched.nextRun('dst', D('2026-10-24T12:00:00Z'))).toEqual(D('2026-10-25T00:30:00.000Z'));
    expect(sched.nextRun('dst', D('2026-10-25T00:30:00Z'))).toEqual(D('2026-10-26T01:30:00.000Z'));
  });

  it('invalid cron or tz never throws out of tick, onBoot or nextRun, and others still run', () => {
    manifests = [
      mk('bad1', { triggers: [sch('not a cron')] }),
      mk('bad2', { triggers: [sch('0 12 * * *', 'Mars/Olympus')] }),
      mk('ok', { triggers: [sch('0 12 * * *')] }),
    ];
    set('2026-06-01T00:00:00Z'); sched.tick(new Date(clock));
    set('2026-06-01T11:00:05Z');
    expect(() => sched.tick(new Date(clock))).not.toThrow();
    expect(() => sched.onBoot(new Date(clock))).not.toThrow();
    expect(sched.nextRun('bad1', new Date(clock))).toBeNull();
    expect(sched.nextRun('bad2', new Date(clock))).toBeNull();
    expect(rows('ok')).toHaveLength(1);
    expect(rows('bad1')).toHaveLength(0);
  });

  it('first ever tick only sets the baseline (no history to catch up)', () => {
    manifests = [mk('daily', { triggers: [sch('0 12 * * *')] })];
    set('2026-06-10T20:00:00Z'); sched.onBoot(new Date(clock));
    expect(rows()).toHaveLength(0);
  });
});

describe('scheduler with an automation that is temporarily invalid', () => {
  it('does not lose the slot that fell while the yaml was broken', () => {
    manifests = [mk('a', { triggers: [sch('0 10 * * *', 'UTC')] })];
    set('2026-06-01T09:00:00Z');
    sched.tick(D('2026-06-01T09:00:00Z')); // fixa o último tick
    const valid = manifests;
    manifests = [];
    unavailable = ['a'];
    set('2026-06-01T10:05:00Z');
    sched.tick(D('2026-06-01T10:05:00Z')); // o slot das 10:00 cai aqui, com o yaml partido
    expect(rows('a')).toHaveLength(0);
    manifests = valid;
    unavailable = [];
    set('2026-06-01T10:10:00Z');
    sched.tick(D('2026-06-01T10:10:00Z'));
    const r = rows('a').filter((x) => x.status !== 'missed');
    expect(r).toHaveLength(1);
    expect(r[0]!.scheduled_for).toBe('2026-06-01T10:00:00.000Z');
  });
});
