import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import type { Manifest } from '../src/manifest/schema.js';
import type { AppConfig } from '../src/config.js';
import type { RunHandle, RunProcessOptions, RunProcessResult } from '../src/runner/process.js';
import { createServices, type Services } from '../src/services/index.js';
import { createApp } from '../src/api/app.js';
import { sessionTtlMs, createToken, createUser, hashPassword, verifyPassword, listTokens, createLoginLimiter, type Scope } from '../src/api/auth.js';
import { scrypt } from 'node:crypto';

let dir: string;
let db: Db;
let clock: number;
let manifests: Manifest[];
let engine: Engine;
let svc: Services;
let app: Hono<any>;
let seq: number;
let config: AppConfig;

const mk = (id: string, over: Partial<Manifest> = {}): Manifest => ({
  id, name: id, description: id, kind: 'script', command: 'node', args: [], cwd: dir, env: {}, external: false,
  triggers: [], sends_external: false, mode: 'draft_only', auto_confirmed: false, timeout_sec: 30,
  retry: { limit: 0, interval_sec: 60, jitter: 0 }, concurrency: 1, overlap: 'skip', locks: [],
  since: { max_window_hours: null }, catchup_window_hours: 24, ...over,
});

function fakeStart(_o: RunProcessOptions): RunHandle {
  let resolve!: (r: RunProcessResult) => void;
  const result = new Promise<RunProcessResult>((r) => (resolve = r));
  return {
    pid: 1,
    result,
    async cancel() { resolve({ exitCode: 1, timedOut: false, cancelled: true, truncated: false, durationMs: 1 }); await result; },
  };
}

const PASSWORD = 'correct horse battery staple';

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-api-'));
  db = openDb(':memory:');
  migrate(db);
  clock = Date.parse('2026-06-01T12:00:00Z');
  seq = 0;
  manifests = [mk('alpha', { config_schema: { type: 'object', properties: { n: { type: 'integer' } }, additionalProperties: false } })];
  config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 4747, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
  engine = new Engine({ db, config, manifests: () => manifests, now: () => new Date(clock), start: fakeStart, newId: () => `run${++seq}` });
  svc = createServices({ db, config, engine, manifests: () => manifests, now: () => new Date(clock) });
  app = createApp({ services: svc, engine, db, config, now: () => new Date(clock) });
  await createUser(db, 'admin', PASSWORD);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Opts { method?: string; headers?: Record<string, string>; json?: unknown; body?: string; host?: string }
function call(path: string, o: Opts = {}): Promise<Response> {
  const headers: Record<string, string> = { host: o.host ?? '127.0.0.1:4747', ...(o.headers ?? {}) };
  let body = o.body;
  if (o.json !== undefined) { body = JSON.stringify(o.json); headers['content-type'] ??= 'application/json'; }
  return Promise.resolve(app.request(path, { method: o.method ?? 'GET', headers, ...(body !== undefined ? { body } : {}) }));
}
const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` });
async function tokenFor(...scopes: Scope[]): Promise<string> {
  return (await createToken(db, `t-${scopes.join('-') || 'none'}`, scopes, new Date(clock))).token;
}
async function login(): Promise<string> {
  const res = await call('/api/login', { method: 'POST', json: { password: PASSWORD } });
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie') ?? '';
  return cookie.split(';')[0] ?? '';
}
const origin = 'http://127.0.0.1:4747';

describe('api', () => {
  it('401 without credentials', async () => {
    expect((await call('/api/automations')).status).toBe(401);
    expect((await call('/api/dashboard')).status).toBe(401);
    expect((await call('/api/automations/alpha/run', { method: 'POST' })).status).toBe(401);
    expect((await call('/api/automations', { headers: bearer('hat_0000000000000000_' + 'A'.repeat(43)) })).status).toBe(401);
    expect((await call('/api/automations', { headers: { authorization: 'Bearer nonsense' } })).status).toBe(401);
    expect((await call('/api/automations', { headers: { cookie: 'heyauto_session=nope' } })).status).toBe(401);
    // nenhuma rota fora health/login fica aberta
    const doc = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'docs', 'openapi.json'), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
    for (const [p, ops] of Object.entries(doc.paths)) {
      if (p === '/api/health' || p === '/api/login') continue;
      for (const method of Object.keys(ops)) {
        const res = await call(p.replace(/\{[^}]+\}/g, 'x'), { method: method.toUpperCase() });
        expect(res.status, `${method} ${p}`).toBe(401);
      }
    }
  });

  it('403 when Host is not 127.0.0.1 or localhost', async () => {
    const t = await tokenFor('read');
    for (const host of ['evil.example', 'evil.example:4747', '127.0.0.1.evil.example', 'localhost.evil.example:4747', '10.0.0.5:4747', '[::1]:4747']) {
      const res = await call('/api/automations', { host, headers: bearer(t) });
      expect(res.status, host).toBe(403);
    }
    expect((await call('/api/health', { host: 'evil.example' })).status).toBe(403);
    // bind-agnóstico: qualquer porta com host local passa
    expect((await call('/api/automations', { host: 'localhost:9999', headers: bearer(t) })).status).toBe(200);
    expect((await call('/api/automations', { host: '127.0.0.1', headers: bearer(t) })).status).toBe(200);
    expect((await call('/api/automations', { host: 'LOCALHOST:4747', headers: bearer(t) })).status).toBe(200);
  });

  it('403 on cookie POST with foreign Origin', async () => {
    const cookie = await login();
    const bad = await call('/api/automations/alpha/pause', { method: 'POST', headers: { cookie, origin: 'https://evil.example' } });
    expect(bad.status).toBe(403);
    const missing = await call('/api/automations/alpha/pause', { method: 'POST', headers: { cookie } });
    expect(missing.status).toBe(403);
    const wrongPort = await call('/api/automations/alpha/pause', { method: 'POST', headers: { cookie, origin: 'http://127.0.0.1:9' } });
    expect(wrongPort.status).toBe(403);
    expect(engine.isPaused('alpha')).toBe(false);
    const ok = await call('/api/automations/alpha/pause', { method: 'POST', headers: { cookie, origin } });
    expect(ok.status).toBe(200);
    expect(engine.isPaused('alpha')).toBe(true);
    // GET com cookie não precisa de Origin
    expect((await call('/api/automations', { headers: { cookie } })).status).toBe(200);
    // token Bearer não tem Origin check (não é enviado por browsers sozinho)
    const t = await tokenFor('config');
    expect((await call('/api/automations/alpha/resume', { method: 'POST', headers: bearer(t) })).status).toBe(200);
  });

  it('token with scope read cannot pause (403)', async () => {
    const t = await tokenFor('read');
    expect((await call('/api/automations', { headers: bearer(t) })).status).toBe(200);
    const res = await call('/api/automations/alpha/pause', { method: 'POST', headers: bearer(t) });
    expect(res.status).toBe(403);
    expect(engine.isPaused('alpha')).toBe(false);
    expect((await call('/api/automations/alpha/run', { method: 'POST', headers: bearer(t) })).status).toBe(403);
    expect((await call('/api/tokens', { headers: bearer(t) })).status).toBe(403);
    // pausar precisa de config
    const c = await tokenFor('config');
    expect((await call('/api/automations/alpha/pause', { method: 'POST', headers: bearer(c) })).status).toBe(200);
    // config sem read não lê
    expect((await call('/api/automations', { headers: bearer(c) })).status).toBe(403);
  });

  it('run-now returns 202 and a run id', async () => {
    const t = await tokenFor('run');
    const res = await call('/api/automations/alpha/run', { method: 'POST', headers: bearer(t) });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { runId: string; status: string };
    expect(body.runId).toBe('run1');
    expect(['queued', 'running']).toContain(body.status);
    const audit = db.prepare('SELECT actor, action FROM audit_log WHERE action = ?').all('run.enqueue') as { actor: string }[];
    expect(audit).toHaveLength(1); // só o motor audita, a rota não duplica
    expect(audit[0]?.actor).toMatch(/^token:t-run#[0-9a-f]{16}$/);
    expect((await call('/api/automations/nope/run', { method: 'POST', headers: bearer(t) })).status).toBe(404);
    const r = await tokenFor('read');
    const detail = await call(`/api/runs/${body.runId}`, { headers: bearer(r) });
    expect(detail.status).toBe(200);
    expect(JSON.stringify(await detail.json())).not.toContain('logPath');
  });

  it('PUT config with stale version returns 409', async () => {
    const t = await tokenFor('read', 'config');
    const first = await call('/api/automations/alpha/config', { method: 'PUT', headers: bearer(t), json: { values: { n: 1 }, version: 0 } });
    expect(first.status).toBe(200);
    const v1 = ((await first.json()) as { version: number }).version;
    expect(v1).toBeGreaterThan(0);
    const stale = await call('/api/automations/alpha/config', { method: 'PUT', headers: bearer(t), json: { values: { n: 2 }, version: 0 } });
    expect(stale.status).toBe(409);
    const invalid = await call('/api/automations/alpha/config', { method: 'PUT', headers: bearer(t), json: { values: { n: 'x' }, version: v1 } });
    expect(invalid.status).toBe(422);
    const got = await call('/api/automations/alpha/config', { headers: bearer(t) });
    expect(((await got.json()) as { values: { n: number } }).values.n).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'config%'").get()).toEqual({ n: 1 });
  });

  it('kill switch on needs run scope, off needs admin', async () => {
    const run = await tokenFor('run');
    const admin = await tokenFor('admin');
    const read = await tokenFor('read');
    expect((await call('/api/killswitch', { method: 'POST', headers: bearer(read), json: { reason: 'x' } })).status).toBe(403);
    expect((await call('/api/killswitch', { method: 'POST', headers: bearer(run), json: {} })).status).toBe(400); // motivo obrigatório
    const on = await call('/api/killswitch', { method: 'POST', headers: bearer(run), json: { reason: 'testing' } });
    expect(on.status).toBe(200);
    expect(engine.killSwitch().engaged).toBe(true);
    expect((await call('/api/killswitch', { method: 'DELETE', headers: bearer(run) })).status).toBe(403);
    expect(engine.killSwitch().engaged).toBe(true);
    const off = await call('/api/killswitch', { method: 'DELETE', headers: bearer(admin) });
    expect(off.status).toBe(200);
    expect(engine.killSwitch().engaged).toBe(false);
    const actions = (db.prepare("SELECT action FROM audit_log WHERE action LIKE 'killswitch%' ORDER BY id").all() as { action: string }[]).map((r) => r.action);
    expect(actions).toEqual(['killswitch.engage', 'killswitch.release']);
  });

  it('token secret never appears in list responses', async () => {
    const admin = await tokenFor('admin');
    const created = await call('/api/tokens', { method: 'POST', headers: bearer(admin), json: { name: 'claude', scopes: ['read', 'run'] } });
    expect(created.status).toBe(201);
    const c = (await created.json()) as { id: string; token: string; scopes: string[] };
    expect(c.token).toMatch(/^hat_/);
    expect(c.scopes).toEqual(['read', 'run']);
    const list = await call('/api/tokens', { headers: bearer(admin) });
    const text = await list.text();
    expect(text).not.toContain(c.token);
    // o segredo base64url pode ter '_': split('_')[2] truncava-o (ou ficava vazio) e dava falsos positivos (~2 % das vezes)
    expect(text).not.toContain(c.token.slice('hat_'.length + 16 + 1));
    expect(text).not.toContain('hash');
    expect(text).toContain('claude');
    // o token novo funciona, na BD só fica o hash
    expect((await call('/api/automations', { headers: bearer(c.token) })).status).toBe(200);
    const row = db.prepare('SELECT hash FROM tokens WHERE id = ?').get(c.id) as { hash: string };
    expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(listTokens(db))).not.toContain(c.token);
    // revogar
    expect((await call(`/api/tokens/${c.id}`, { method: 'DELETE', headers: bearer(admin) })).status).toBe(200);
    expect((await call('/api/automations', { headers: bearer(c.token) })).status).toBe(401);
    const actions = (db.prepare("SELECT action FROM audit_log WHERE action LIKE 'token%' ORDER BY id").all() as { action: string }[]).map((r) => r.action);
    expect(actions).toEqual(['token.create', 'token.revoke']);
    // âmbito inválido
    expect((await call('/api/tokens', { method: 'POST', headers: bearer(admin), json: { name: 'x', scopes: ['root'] } })).status).toBe(400);
    expect((await call('/api/tokens', { method: 'POST', headers: bearer(admin), json: { name: 'x', scopes: [] } })).status).toBe(400);
  });

  it('health returns ok without auth', async () => {
    const res = await call('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  // ----- extras de segurança -----
  it('login sets an HttpOnly SameSite=Strict cookie with a random session id; logout invalidates it', async () => {
    const res = await call('/api/login', { method: 'POST', json: { password: PASSWORD } });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(setCookie).toMatch(/Path=\//);
    expect(setCookie).toMatch(/Max-Age=\d+/);
    const sid = (setCookie.split(';')[0] as string).split('=')[1] as string;
    expect(sid.length).toBeGreaterThanOrEqual(43); // 32 bytes base64url
    const stored = db.prepare('SELECT id FROM sessions').all() as { id: string }[];
    expect(stored).toHaveLength(1);
    expect(stored[0]?.id).not.toBe(sid); // só o hash fica na BD
    expect(JSON.stringify(await res.json())).not.toContain(sid);
    const cookie = `heyauto_session=${sid}`;
    expect((await call('/api/automations', { headers: { cookie } })).status).toBe(200);
    const out = await call('/api/logout', { method: 'POST', headers: { cookie, origin } });
    expect(out.status).toBe(200);
    expect((await call('/api/automations', { headers: { cookie } })).status).toBe(401);
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
  });

  it('sessions expire', async () => {
    const cookie = await login();
    clock += sessionTtlMs() + 3_600_000; // independent of HEYAUTO_SESSION_HOURS in the shell
    expect((await call('/api/automations', { headers: { cookie } })).status).toBe(401);
  });

  it('login rejects a wrong password, backs off after repeated failures, and a good login still needs the lock to pass', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await call('/api/login', { method: 'POST', json: { password: 'wrong-password-' + i } });
      expect(r.status).toBe(401);
    }
    const locked = await call('/api/login', { method: 'POST', json: { password: PASSWORD } });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
    clock += 60_000;
    const ok = await call('/api/login', { method: 'POST', json: { password: PASSWORD } });
    expect(ok.status).toBe(200);
  });

  it('login refuses a foreign Origin', async () => {
    const r = await call('/api/login', { method: 'POST', headers: { origin: 'https://evil.example' }, json: { password: PASSWORD } });
    expect(r.status).toBe(403);
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
  });

  it('scrypt hashes use a per-user salt and verify in constant time', async () => {
    const a = await hashPassword('same password 123');
    const b = await hashPassword('same password 123');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('same password 123', a)).toBe(true);
    expect(await verifyPassword('same password 124', a)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
    const row = db.prepare('SELECT password_hash FROM users').get() as { password_hash: string };
    expect(row.password_hash).not.toContain(PASSWORD);
  });

  it('force-run of a paused automation needs scope config (run is not enough); kill switch still blocks', async () => {
    const run = await tokenFor('run');
    const cfg = await tokenFor('run', 'config');
    engine.pause('alpha', 'test');
    const denied = await call('/api/automations/alpha/run', { method: 'POST', headers: bearer(run), json: { force: true } });
    expect(denied.status).toBe(403);
    expect(db.prepare('SELECT COUNT(*) AS n FROM runs').get()).toEqual({ n: 0 });
    const ok = await call('/api/automations/alpha/run', { method: 'POST', headers: bearer(cfg), json: { force: true } });
    expect(ok.status).toBe(202);
    expect(['queued', 'running']).toContain(((await ok.json()) as { status: string }).status);
    // sem force continua a ser pedido normal (fica skipped, 202)
    const plain = await call('/api/automations/alpha/run', { method: 'POST', headers: bearer(run) });
    expect(plain.status).toBe(202);
    expect(((await plain.json()) as { status: string }).status).toBe('skipped');
    // force em automação não pausada não precisa de config
    engine.resume('alpha', 'test');
    expect((await call('/api/automations/alpha/run', { method: 'POST', headers: bearer(run), json: { force: true } })).status).toBe(202);
    // kill switch vence o force, mesmo com config
    engine.pause('alpha', 'test');
    await engine.engageKillSwitch('test', 'test');
    const killed = await call('/api/automations/alpha/run', { method: 'POST', headers: bearer(cfg), json: { force: true } });
    expect(killed.status).toBe(202);
    expect(((await killed.json()) as { error: string }).error).toContain('kill switch');
  });

  it('logout with a token (no cookie session) is 200 and writes no audit row; cookie logout is audited', async () => {
    const t = await tokenFor('read');
    expect((await call('/api/logout', { method: 'POST', headers: bearer(t) })).status).toBe(200);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'logout'").get()).toEqual({ n: 0 });
    const cookie = await login();
    expect((await call('/api/logout', { method: 'POST', headers: { cookie, origin } })).status).toBe(200);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'logout'").get()).toEqual({ n: 1 });
  });

  it('token audit actor includes the token id so duplicate names are distinguishable', async () => {
    const a = await createToken(db, 'dup', ['run'], new Date(clock));
    await call('/api/automations/alpha/run', { method: 'POST', headers: bearer(a.token) });
    const row = db.prepare("SELECT actor FROM audit_log WHERE action = 'run.enqueue'").get() as { actor: string };
    expect(row.actor).toBe(`token:dup#${a.id}`);
  });

  it('new password hashes use scrypt N=2^17 and old N=2^15 hashes still verify', async () => {
    const h = await hashPassword('some password 12345');
    expect(h.split('$')[1]).toBe(String(1 << 17));
    expect(await verifyPassword('some password 12345', h)).toBe(true);
    const salt = Buffer.from('0123456789abcdef');
    const key: Buffer = await new Promise((res, rej) => scrypt('old password 12345', salt, 64, { N: 1 << 15, r: 8, p: 1, maxmem: 128 * (1 << 15) * 8 * 2 + 1048576 }, (e, k) => (e ? rej(e) : res(k))));
    const old = `scrypt$${1 << 15}$8$1$${salt.toString('base64url')}$${key.toString('base64url')}`;
    expect(await verifyPassword('old password 12345', old)).toBe(true);
    expect(await verifyPassword('old password 12346', old)).toBe(false);
  });

  it('login failure counter decays after 1 h without failures', () => {
    const l = createLoginLimiter();
    const t0 = Date.parse('2026-06-01T12:00:00Z');
    for (let i = 0; i < 4; i++) l.fail(new Date(t0 + i * 1000));
    const later = new Date(t0 + 3_600_000 + 10_000);
    l.fail(later); // sem decaimento seria a 5.ª falha e bloquearia
    expect(l.blockedFor(later)).toBe(0);
    for (let i = 1; i < 4; i++) l.fail(new Date(later.getTime() + i * 1000));
    expect(l.blockedFor(new Date(later.getTime() + 3000))).toBe(0); // 4 falhas desde o decaimento: livre
    l.fail(new Date(later.getTime() + 4000));
    expect(l.blockedFor(new Date(later.getTime() + 4000))).toBeGreaterThan(0);
  });

  it('is JSON only and limits the body size', async () => {
    const t = await tokenFor('read', 'config');
    const text = await call('/api/automations/alpha/config', { method: 'PUT', headers: { ...bearer(t), 'content-type': 'text/plain' }, body: '{"values":{},"version":0}' });
    expect(text.status).toBe(415);
    const form = await call('/api/automations/alpha/config', { method: 'PUT', headers: { ...bearer(t), 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=b' });
    expect(form.status).toBe(415);
    const big = await call('/api/automations/alpha/config', { method: 'PUT', headers: bearer(t), json: { values: { pad: 'x'.repeat(200_000) }, version: 0 } });
    expect(big.status).toBe(413);
    const malformed = await call('/api/automations/alpha/config', { method: 'PUT', headers: { ...bearer(t), 'content-type': 'application/json' }, body: '{nope' });
    expect(malformed.status).toBe(400);
  });

  it('validates path params and query values', async () => {
    const t = await tokenFor('read', 'run');
    for (const bad of ['..%2F..%2Fetc', 'A_B', 'x'.repeat(200), '%00']) {
      const res = await call(`/api/automations/${bad}`, { headers: bearer(t) });
      expect([400, 404], bad).toContain(res.status);
    }
    expect((await call('/api/automations/Bad_Id', { headers: bearer(t) })).status).toBe(400);
    expect((await call('/api/runs/bad.id', { headers: bearer(t) })).status).toBe(400);
    expect((await call('/api/runs?limit=abc', { headers: bearer(t) })).status).toBe(400);
    expect((await call('/api/runs?status=bogus', { headers: bearer(t) })).status).toBe(400);
    expect((await call('/api/runs?limit=5000', { headers: bearer(t) })).status).toBe(400);
    expect((await call('/api/runs/missing1', { headers: bearer(t) })).status).toBe(404);
    expect((await call('/api/runs/missing1/log', { headers: bearer(t) })).status).toBe(404);
    expect((await call('/api/runs/missing1/cancel', { method: 'POST', headers: bearer(t) })).status).toBe(404);
  });

  it('error bodies carry no stack traces or internal paths', async () => {
    const t = await tokenFor('read', 'run', 'config');
    const bodies: string[] = [];
    bodies.push(await (await call('/api/automations/nope', { headers: bearer(t) })).text());
    bodies.push(await (await call('/api/nothing-here', { headers: bearer(t) })).text());
    bodies.push(await (await call('/api/automations/alpha/config', { method: 'PUT', headers: bearer(t), json: { values: { n: 'x' }, version: 0 } })).text());
    bodies.push(await (await call('/api/automations/alpha/config', { method: 'PUT', headers: bearer(t), json: { wrong: true } })).text());
    // falha interna: serviço rebenta com um erro que cita caminhos
    const boom = createApp({
      services: { ...svc, dashboard: () => { throw new Error(`ENOENT: open '${dir}\\secret.db'\n    at x (C:\\code\\file.ts:1:1)`); } } as Services,
      engine, db, config,
    });
    const res = await boom.request('/api/dashboard', { headers: { host: '127.0.0.1:4747', ...bearer(t) } });
    expect(res.status).toBe(500);
    bodies.push(await res.text());
    for (const b of bodies) {
      expect(b).not.toMatch(/\bat \S+ \(|node_modules|\.ts:\d|ENOENT|secret\.db/);
      expect(b).not.toContain(dir);
      expect(JSON.parse(b)).toHaveProperty('error.code');
    }
  });

  it('sends hardening headers and no CORS headers', async () => {
    const t = await tokenFor('read');
    const res = await call('/api/automations', { headers: { ...bearer(t), origin: 'https://evil.example' } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const pre = await call('/api/automations/alpha/pause', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    expect(pre.status).not.toBe(200);
  });

  it('lists runs, queue, dashboard and audit for a read token', async () => {
    const run = await tokenFor('run', 'read');
    await call('/api/automations/alpha/run', { method: 'POST', headers: bearer(run) });
    const runs = (await (await call('/api/runs?automationId=alpha&limit=10', { headers: bearer(run) })).json()) as { id: string }[];
    expect(runs.map((r) => r.id)).toEqual(['run1']);
    expect((await call('/api/queue', { headers: bearer(run) })).status).toBe(200);
    const dash = (await (await call('/api/dashboard', { headers: bearer(run) })).json()) as { runs24h: unknown };
    expect(dash.runs24h).toBeDefined();
    const audit = (await (await call('/api/audit?limit=5', { headers: bearer(run) })).json()) as { actor: string }[];
    expect(audit[0]?.actor).toMatch(/^token:t-run-read#[0-9a-f]{16}$/);
    const log = await call('/api/runs/run1/log?tail=10', { headers: bearer(run) });
    expect(log.status).toBe(200);
    const one = await call('/api/automations/alpha', { headers: bearer(run) });
    expect(((await one.json()) as { id: string }).id).toBe('alpha');
    expect((await call('/api/runs/run1/cancel', { method: 'POST', headers: bearer(run) })).status).toBe(200);
  });

  it('pause accepts until and reason, resume clears it', async () => {
    const t = await tokenFor('config', 'read');
    const until = new Date(clock + 3_600_000).toISOString();
    const p = await call('/api/automations/alpha/pause', { method: 'POST', headers: bearer(t), json: { until, reason: 'maintenance' } });
    expect(p.status).toBe(200);
    const view = (await (await call('/api/automations/alpha', { headers: bearer(t) })).json()) as { paused: boolean; pauseReason: string };
    expect(view.paused).toBe(true);
    expect(view.pauseReason).toBe('maintenance');
    expect((await call('/api/automations/alpha/pause', { method: 'POST', headers: bearer(t), json: { until: 'not-a-date' } })).status).toBe(400);
    expect((await call('/api/automations/alpha/resume', { method: 'POST', headers: bearer(t) })).status).toBe(200);
  });

  it('queue shows position and the reason each run still waits', async () => {
    manifests.push(mk('beta'), mk('gamma'), mk('delta'));
    const t = await tokenFor('run', 'read');
    for (const id of ['alpha', 'beta', 'gamma', 'delta']) await call(`/api/automations/${id}/run`, { method: 'POST', headers: bearer(t) });
    const q = (await (await call('/api/queue', { headers: bearer(t) })).json()) as { id: string; position: number; reason: { code: string; limit?: number } }[];
    // globalConcurrency = 2: alpha e beta correm, gamma e delta esperam
    expect(q.map((x) => [x.id, x.position])).toEqual([['run3', 1], ['run4', 2]]);
    expect(q.every((x) => x.reason.code === 'global_concurrency' && x.reason.limit === 2)).toBe(true);
    // a mesma automação a correr
    manifests.push(mk('zeta', { overlap: 'queue' }));
    config.globalConcurrency = 5;
    await call('/api/automations/zeta/run', { method: 'POST', headers: bearer(t) });
    await call('/api/automations/zeta/run', { method: 'POST', headers: bearer(t) });
    const q2 = (await (await call('/api/queue', { headers: bearer(t) })).json()) as { automationId: string; reason: { code: string } }[];
    expect(q2.find((x) => x.automationId === 'zeta')?.reason.code).toBe('same_automation_running');
    // kill switch domina
    const admin = await tokenFor('admin', 'run');
    await call('/api/killswitch', { method: 'POST', headers: bearer(admin), json: { reason: 'test' } });
    const q3 = (await (await call('/api/queue', { headers: bearer(t) })).json()) as unknown[];
    expect(q3).toEqual([]); // o kill switch cancela a fila
    expect((await call('/api/queue')).status).toBe(401);
  });

  it('settings are readable (read scope), read-only and expose no secrets', async () => {
    expect((await call('/api/settings')).status).toBe(401);
    const t = await tokenFor('read');
    const res = await call('/api/settings', { headers: bearer(t) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ globalConcurrency: 2, logRetentionDays: 30, tz: 'UTC', port: 4747, editable: false });
    expect((await call('/api/settings', { method: 'PUT', headers: bearer(t), json: { globalConcurrency: 9 } })).status).toBe(404);
  });

  it('committed docs/openapi.json lists every route with security', () => {
    const file = join(import.meta.dirname, '..', 'docs', 'openapi.json');
    expect(existsSync(file)).toBe(true);
    const doc = JSON.parse(readFileSync(file, 'utf8')) as { openapi: string; paths: Record<string, Record<string, { security?: unknown }>>; components: { securitySchemes: object } };
    expect(doc.openapi).toMatch(/^3\.1/);
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining([
      '/api/health', '/api/login', '/api/dashboard', '/api/automations', '/api/automations/{id}', '/api/automations/{id}/run',
      '/api/automations/{id}/config', '/api/runs', '/api/runs/{id}/log', '/api/runs/{id}/cancel', '/api/queue', '/api/settings', '/api/killswitch', '/api/audit', '/api/tokens', '/api/tokens/{id}',
    ]));
    expect(Object.keys(doc.components.securitySchemes).sort()).toEqual(['bearerToken', 'sessionCookie']);
    for (const [p, ops] of Object.entries(doc.paths)) {
      for (const [m, op] of Object.entries(ops)) {
        if (p === '/api/health' || p === '/api/login') continue;
        expect(op.security, `${m} ${p}`).toBeDefined();
      }
    }
  });
});
