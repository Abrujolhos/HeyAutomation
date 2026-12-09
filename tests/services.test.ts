import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import type { Manifest } from '../src/manifest/schema.js';
import type { AppConfig } from '../src/config.js';
import { createServices, VersionConflictError, ConfigValidationError, type Services } from '../src/services/index.js';

let dir: string;
let db: Db;
let clock: number;
let manifests: Manifest[];
let engine: Engine;
let svc: Services;
let seq: number;

const mk = (id: string, over: Partial<Manifest> = {}): Manifest => ({
  id, name: id, description: id, kind: 'script', command: 'node', args: [], cwd: dir, env: {}, external: false,
  triggers: [], sends_external: false, mode: 'draft_only', auto_confirmed: false, timeout_sec: 30,
  retry: { limit: 0, interval_sec: 60, jitter: 0 }, concurrency: 1, overlap: 'skip', locks: [],
  since: { max_window_hours: null }, catchup_window_hours: 24, ...over,
});
const iso = (ms: number) => new Date(ms).toISOString();
const HOUR = 3_600_000;

function addRun(automationId: string, status: string, o: { queuedAt?: number; startedAt?: number; finishedAt?: number; logPath?: string; id?: string } = {}): string {
  const id = o.id ?? `r${++seq}`;
  db.prepare(
    `INSERT INTO runs (id, automation_id, trigger, status, attempt, queued_at, started_at, finished_at, mode, log_path)
     VALUES (?,?,?,?,1,?,?,?,?,?)`,
  ).run(id, automationId, 'manual', status, iso(o.queuedAt ?? clock), o.startedAt ? iso(o.startedAt) : null,
    o.finishedAt ? iso(o.finishedAt) : null, 'draft', o.logPath ?? join(dir, 'data', 'logs', `${id}.log`));
  return id;
}
const auditRows = () => db.prepare('SELECT actor, action, target FROM audit_log ORDER BY id').all() as { actor: string; action: string; target: string }[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-svc-'));
  mkdirSync(join(dir, 'data', 'logs'), { recursive: true });
  db = openDb(':memory:');
  migrate(db);
  clock = Date.parse('2026-06-01T12:00:00Z');
  seq = 0;
  manifests = [];
  const config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 1, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
  engine = new Engine({ db, config, manifests: () => manifests, now: () => new Date(clock), start: () => { throw new Error('not used'); }, newId: () => `e${++seq}` });
  svc = createServices({ db, config, engine, manifests: () => manifests, now: () => new Date(clock) });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('services', () => {
  it('list reflects paused, running and late', () => {
    const hourly = { type: 'schedule' as const, cron: '0 * * * *' };
    manifests = [mk('idle'), mk('paused', { triggers: [hourly] }), mk('busy'), mk('stale', { triggers: [hourly] }), mk('fresh', { triggers: [hourly] })];
    engine.pause('paused', 'tester', undefined, 'maintenance');
    addRun('busy', 'running', { startedAt: clock - 1000 });
    db.prepare('INSERT INTO automation_state (id, last_success_at) VALUES (?,?)').run('stale', iso(clock - 3 * HOUR));
    db.prepare('INSERT INTO automation_state (id, last_success_at) VALUES (?,?)').run('fresh', iso(clock - 1.5 * HOUR));
    const by = Object.fromEntries(svc.automations.list().map((v) => [v.id, v]));
    expect(by.idle!.status).toBe('idle');
    expect(by.paused!.status).toBe('paused');
    expect(by.paused!.paused).toBe(true);
    expect(by.paused!.pauseReason).toBe('maintenance');
    expect(by.paused!.nextRunAt).toBeNull();
    expect(by.busy!.status).toBe('running');
    expect(by.stale!.status).toBe('late');
    expect(by.fresh!.status).toBe('idle');
    expect(by.fresh!.nextRunAt).toBe('2026-06-01T13:00:00.000Z');
    expect(svc.automations.get('nope')).toBeUndefined();
    expect(svc.dashboard().late).toEqual(['stale']);
    // o motor não duplica: pausar já gravou a sua linha, os serviços não gravam mais nenhuma
    expect(auditRows()).toEqual([{ actor: 'tester', action: 'automation.pause', target: 'paused' }]);
  });

  it('late: weekday and multi-slot crons are not late between expected slots', () => {
    const wd = { type: 'schedule' as const, cron: '0 9 * * 1-5' };
    const twice = { type: 'schedule' as const, cron: '0 9,18 * * *' };
    manifests = [mk('wd', { triggers: [wd] }), mk('tw', { triggers: [twice] })];
    db.prepare('INSERT INTO automation_state (id, last_success_at) VALUES (?,?)').run('wd', '2026-06-05T09:00:00Z'); // sexta
    db.prepare('INSERT INTO automation_state (id, last_success_at) VALUES (?,?)').run('tw', '2026-06-06T09:00:00Z');
    clock = Date.parse('2026-06-07T09:01:00Z'); // domingo
    expect(svc.automations.get('wd')!.status).not.toBe('late');
    clock = Date.parse('2026-06-07T03:30:00Z'); // 18,5 h depois, mas só o slot das 18:00 passou; o das 09:00 ainda não
    expect(svc.automations.get('tw')!.status).not.toBe('late');
    expect(svc.dashboard().late).toEqual([]);
  });

  it('late: two consecutive expected slots passed without success', () => {
    manifests = [mk('wd', { triggers: [{ type: 'schedule', cron: '0 9 * * 1-5' }] })];
    db.prepare('INSERT INTO automation_state (id, last_success_at) VALUES (?,?)').run('wd', '2026-06-05T09:00:00Z');
    clock = Date.parse('2026-06-09T09:01:00Z'); // terça: segunda e terça passaram
    expect(svc.automations.get('wd')!.status).toBe('late');
    expect(svc.dashboard().late).toEqual(['wd']);
    clock = Date.parse('2026-06-08T09:01:00Z'); // segunda: só um slot passou
    expect(svc.automations.get('wd')!.status).not.toBe('late');
  });

  it('runs.list pages through runs that share the same queued_at', () => {
    manifests = [mk('a')];
    const a = addRun('a', 'failed', { queuedAt: clock });
    const b = addRun('a', 'failed', { queuedAt: clock });
    const c = addRun('a', 'failed', { queuedAt: clock });
    const p1 = svc.runs.list({ limit: 1 });
    expect(p1).toHaveLength(1);
    expect(p1[0]!.queuedAt).toBe(iso(clock));
    const p2 = svc.runs.list({ limit: 1, before: p1[0]!.id });
    const p3 = svc.runs.list({ limit: 1, before: p2[0]!.id });
    const p4 = svc.runs.list({ limit: 1, before: p3[0]!.id });
    expect([p1[0]!.id, p2[0]!.id, p3[0]!.id].sort()).toEqual([a, b, c].sort());
    expect(p4).toEqual([]);
    // cursor por data continua a funcionar
    addRun('a', 'failed', { queuedAt: clock - HOUR });
    expect(svc.runs.list({ before: iso(clock) })).toHaveLength(1);
  });

  it('automations with manifest errors show up as invalid', () => {
    manifests = [mk('good')];
    const s = createServices({
      db, config: { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 1, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig,
      engine, manifests: () => manifests, now: () => new Date(clock),
      loadErrors: () => [{ folder: 'broken', issues: ['command: required', 'timeout_sec: too big'] }],
    });
    const list = s.automations.list();
    expect(list.map((v) => v.id)).toEqual(['good', 'broken']);
    const bad = list[1]!;
    expect(bad.status).toBe('invalid');
    expect(bad.error).toContain('command: required');
    expect(bad.error).toContain('timeout_sec: too big');
    expect(s.automations.get('broken')?.status).toBe('invalid');
    expect(list[0]!.error).toBeNull();
  });

  it('runs.readLog treats NaN or negative offset/tail as defaults', () => {
    manifests = [mk('a')];
    const file = join(dir, 'data', 'logs', 'N.log');
    writeFileSync(file, 'one\ntwo\nthree\n');
    const id = addRun('a', 'failed', { logPath: file, id: 'N' });
    expect(svc.runs.readLog(id, { offset: NaN })).toEqual({ text: 'one\ntwo\nthree\n', nextOffset: 14 });
    expect(svc.runs.readLog(id, { offset: -5 })).toEqual({ text: 'one\ntwo\nthree\n', nextOffset: 14 });
    expect(svc.runs.readLog(id, { tail: NaN }).text).toBe('one\ntwo\nthree\n');
    expect(svc.runs.readLog(id, { tail: -3 }).text).toBe('one\ntwo\nthree\n');
    expect(svc.runs.readLog(id, { offset: Infinity })).toEqual({ text: '', nextOffset: 14 });
  });

  it('config.set validates string formats (email) without unknown-format noise', () => {
    const fmt = { type: 'object', properties: { mail: { type: 'string', format: 'email' } }, required: ['mail'] };
    manifests = [mk('c', { config_schema: fmt })];
    expect(() => svc.config.set('c', { mail: 'nope' }, 'admin', 0)).toThrow(ConfigValidationError);
    expect(svc.config.set('c', { mail: 'a@b.pt' }, 'admin', 0)).toEqual({ version: 1 });
  });

  const schema = { type: 'object', properties: { limit: { type: 'integer', minimum: 1 } }, required: ['limit'], additionalProperties: false };

  it('config.set validates against schema', () => {
    manifests = [mk('c', { config_schema: schema, config_defaults: { limit: 5 } }), mk('plain')];
    expect(svc.config.get('c')).toEqual({ schema, values: { limit: 5 }, version: 0 });
    expect(() => svc.config.set('c', { limit: 'x' }, 'admin', 0)).toThrow(ConfigValidationError);
    expect(() => svc.config.set('c', { limit: 0 }, 'admin', 0)).toThrow(ConfigValidationError);
    expect(() => svc.config.set('plain', {}, 'admin', 0)).toThrow(ConfigValidationError);
    expect(svc.config.set('c', { limit: 9 }, 'admin', 0)).toEqual({ version: 1 });
    expect(svc.config.get('c')).toMatchObject({ values: { limit: 9 }, version: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM config_history').get()).toEqual({ n: 1 });
    expect(auditRows()).toEqual([{ actor: 'admin', action: 'config.set', target: 'c' }]); // inválidos não gravam nada
  });

  it('config.set rejects stale version', () => {
    manifests = [mk('c', { config_schema: schema })];
    svc.config.set('c', { limit: 1 }, 'a', 0);
    svc.config.set('c', { limit: 2 }, 'b', 1);
    expect(() => svc.config.set('c', { limit: 3 }, 'c', 1)).toThrow(VersionConflictError);
    expect(svc.config.get('c')).toMatchObject({ values: { limit: 2 }, version: 2 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM config_history').get()).toEqual({ n: 2 });
    expect(auditRows()).toHaveLength(2);
  });

  it('runs.readLog tail returns last N lines and a nextOffset', () => {
    manifests = [mk('a')];
    const file = join(dir, 'data', 'logs', 'L.log');
    const lines = Array.from({ length: 100000 }, (_, i) => `line ${i}`);
    writeFileSync(file, lines.join('\n') + '\n');
    const id = addRun('a', 'succeeded', { logPath: file, id: 'L' });
    const t = svc.runs.readLog(id, { tail: 3 });
    expect(t.text).toBe('line 99997\nline 99998\nline 99999\n');
    const size = Buffer.byteLength(lines.join('\n') + '\n');
    expect(t.nextOffset).toBe(size);
    // offset: continua daqui; nada novo, depois só o acrescentado
    expect(svc.runs.readLog(id, { offset: t.nextOffset })).toEqual({ text: '', nextOffset: size });
    writeFileSync(file, 'more\n', { flag: 'a' });
    expect(svc.runs.readLog(id, { offset: size })).toEqual({ text: 'more\n', nextOffset: size + 5 });
    // offset a partir do início lê um bloco limitado, sem carregar o ficheiro todo, e acaba numa linha inteira
    const head = svc.runs.readLog(id, { offset: 0 });
    expect(head.text.endsWith('\n')).toBe(true);
    expect(Buffer.byteLength(head.text)).toBeLessThanOrEqual(1024 * 1024);
    expect(head.nextOffset).toBe(Buffer.byteLength(head.text));
    expect(svc.runs.readLog('missing', { tail: 3 })).toEqual({ text: '', nextOffset: 0 });
  });

  it('runs.readLog offset cut never splits a UTF-8 character and nextOffset does not skip bytes', () => {
    manifests = [mk('a')];
    const file = join(dir, 'data', 'logs', 'U.log');
    const content = 'é'.repeat(12) + '€'.repeat(6) + '\n' + 'ação\n';
    writeFileSync(file, content);
    const id = addRun('a', 'succeeded', { logPath: file, id: 'U' });
    for (const maxBytes of [1, 3, 5, 7]) {
      let off = 0; let acc = '';
      for (let i = 0; i < 500; i++) {
        const r = svc.runs.readLog(id, { offset: off, maxBytes });
        expect(r.text).not.toContain('�');
        if (r.text === '') break;
        acc += r.text; off = r.nextOffset;
      }
      expect(acc).toBe(content);
    }
  });

  it('runs.readLog tail respects maxBytes and returns whole lines / characters', () => {
    manifests = [mk('a')];
    const file = join(dir, 'data', 'logs', 'T.log');
    writeFileSync(file, Array.from({ length: 100 }, (_, i) => `linha ${i}`).join('\n') + '\n');
    const id = addRun('a', 'succeeded', { logPath: file, id: 'T' });
    const t = svc.runs.readLog(id, { tail: 100, maxBytes: 30 });
    expect(Buffer.byteLength(t.text)).toBeLessThanOrEqual(30);
    expect(t.text.endsWith('linha 99\n')).toBe(true);
    expect(t.text.startsWith('linha ')).toBe(true);
    const big = join(dir, 'data', 'logs', 'T2.log');
    writeFileSync(big, 'ç'.repeat(100) + '\n');
    const id2 = addRun('a', 'succeeded', { logPath: big, id: 'T2' });
    const t2 = svc.runs.readLog(id2, { tail: 5, maxBytes: 11 });
    expect(Buffer.byteLength(t2.text)).toBeLessThanOrEqual(11);
    expect(t2.text).not.toContain('�');
  });

  it('runs.readLog never reads outside the data dir', () => {
    manifests = [mk('a')];
    const outside = join(dir, 'secret.txt');
    writeFileSync(outside, 'top secret\n');
    const id = addRun('a', 'failed', { logPath: outside });
    expect(svc.runs.readLog(id, { tail: 5 })).toEqual({ text: '', nextOffset: 0 });
    const esc = addRun('a', 'failed', { logPath: join(dir, 'data', 'logs', '..', '..', 'secret.txt') });
    expect(svc.runs.readLog(esc, { offset: 0 })).toEqual({ text: '', nextOffset: 0 });
  });

  it('dashboard counts last 24h and success rate', () => {
    manifests = [mk('a')];
    addRun('a', 'succeeded', { queuedAt: clock - 2 * HOUR });
    addRun('a', 'succeeded', { queuedAt: clock - 3 * HOUR });
    addRun('a', 'succeeded', { queuedAt: clock - 4 * HOUR });
    addRun('a', 'failed', { queuedAt: clock - 5 * HOUR });
    addRun('a', 'cancelled', { queuedAt: clock - 6 * HOUR });
    addRun('a', 'succeeded', { queuedAt: clock - 30 * HOUR }); // fora da janela
    addRun('a', 'queued');
    addRun('a', 'running', { startedAt: clock });
    const d = svc.dashboard();
    expect(d.runs24h).toEqual({ total: 7, succeeded: 3, failed: 1, cancelled: 1 });
    expect(d.successRate24h).toBeCloseTo(0.75);
    expect([d.queued, d.running]).toEqual([1, 1]);
    expect(d.killSwitch.engaged).toBe(false);
    engine.releaseKillSwitch('admin'); // sem efeito, só para ter o estado base
    void engine.engageKillSwitch('test', 'admin');
    const k = svc.dashboard();
    expect(k.killSwitch.engaged).toBe(true);
    expect(k.killSwitch.reason).toBe('test');
  });

  it('every command writes an audit row with the actor', () => {
    manifests = [mk('c', { config_schema: schema })];
    svc.config.set('c', { limit: 4 }, 'claude:token-x', 0);
    svc.audit.write('admin', 'custom.action', 'c', { a: 1 });
    const list = svc.audit.list(10);
    expect(list.map((e) => [e.actor, e.action, e.target])).toEqual([
      ['admin', 'custom.action', 'c'],
      ['claude:token-x', 'config.set', 'c'],
    ]);
    expect(list[0]!.detail).toEqual({ a: 1 });
    expect(list[1]!.detail).toEqual({ version: 1, keys: ['limit'] });
  });
});
