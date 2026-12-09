import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import type { Manifest } from '../src/manifest/schema.js';
import type { AppConfig } from '../src/config.js';
import type { RunHandle, RunProcessOptions, RunProcessResult } from '../src/runner/process.js';
import { createServices, type Services } from '../src/services/index.js';
import { createApp, buildOpenApiDocument } from '../src/api/app.js';
import { createToken, type Scope } from '../src/api/auth.js';
import { createSecretResolver } from '../src/secrets/resolver.js';
import { createMemVault } from './helpers/memvault.js';
import { MCP_TOOL_NAMES } from '../src/mcp/server.js';

const VALUE = 'Sup3r-Secret-Value-ZZ9';
let dir: string;
let db: Db;
let app: Hono<any>;
let svc: Services;
let vault: ReturnType<typeof createMemVault>;
const manifests: Manifest[] = [];

const mk = (id: string, over: Partial<Manifest> = {}): Manifest => ({
  id, name: id, description: id, kind: 'script', command: 'node', args: [], cwd: '.', env: {}, external: false,
  triggers: [], sends_external: false, mode: 'draft_only', auto_confirmed: false, timeout_sec: 30,
  retry: { limit: 0, interval_sec: 60, jitter: 0 }, concurrency: 1, overlap: 'skip', locks: [],
  since: { max_window_hours: null }, catchup_window_hours: 24, ...over,
});
function fakeStart(_o: RunProcessOptions): RunHandle {
  let resolve!: (r: RunProcessResult) => void;
  const result = new Promise<RunProcessResult>((r) => (resolve = r));
  return { pid: 1, result, async cancel() { resolve({ exitCode: 1, timedOut: false, cancelled: true, truncated: false, durationMs: 1 }); await result; } };
}
let tokens: Record<Scope, string>;
const auth = (s: Scope): Record<string, string> => ({ authorization: `Bearer ${tokens[s]}` });
const call = (path: string, o: { method?: string; scope?: Scope; json?: unknown; body?: string } = {}): Promise<Response> => {
  const headers: Record<string, string> = { host: '127.0.0.1:4747', ...(o.scope ? auth(o.scope) : {}) };
  let body = o.body;
  if (o.json !== undefined) { body = JSON.stringify(o.json); headers['content-type'] = 'application/json'; }
  return Promise.resolve(app.request(path, { method: o.method ?? 'GET', headers, ...(body !== undefined ? { body } : {}) }));
};
const auditRows = () => db.prepare('SELECT actor, action, target, detail FROM audit_log ORDER BY id').all() as { actor: string; action: string; target: string | null; detail: string | null }[];
const dbDump = (): string => {
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
  return names.map((n) => JSON.stringify(db.prepare(`SELECT * FROM "${n}"`).all())).join('\n');
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-secapi-'));
  db = openDb(':memory:');
  migrate(db);
  manifests.length = 0;
  manifests.push(mk('alpha', { secrets: { API_KEY: 'wincred:openai', OTHER: 'wincred:Missing-One' } }));
  const config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 4747, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
  vault = createMemVault({ openai: 'openai-secret-value-1' });
  const resolver = createSecretResolver({ providers: { wincred: vault } });
  const engine = new Engine({ db, config, manifests: () => manifests, now: () => new Date('2026-06-01T12:00:00Z'), start: fakeStart, newId: () => 'run1', secrets: resolver });
  svc = createServices({ db, config, engine, manifests: () => manifests, secrets: { vault, resolver } });
  app = createApp({ services: svc, engine, db, config });
  tokens = {} as Record<Scope, string>;
  for (const s of ['read', 'run', 'config', 'admin'] as Scope[]) tokens[s] = (await createToken(db, `t-${s}`, [s], new Date())).token;
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

describe('REST /api/secrets', () => {
  it('GET needs auth and the config scope', async () => {
    expect((await call('/api/secrets')).status).toBe(401);
    expect((await call('/api/secrets', { scope: 'read' })).status).toBe(403);
    expect((await call('/api/secrets', { scope: 'run' })).status).toBe(403);
    expect((await call('/api/secrets', { scope: 'config' })).status).toBe(200);
  });
  it('GET lists names and state (union of stored and referenced), never values', async () => {
    await vault.set('extra', VALUE);
    const res = await call('/api/secrets', { scope: 'admin' });
    const body = await res.json() as { name: string; exists: boolean; usedBy: string[] }[];
    expect(body).toEqual([
      { name: 'extra', exists: true, usedBy: [] },
      { name: 'missing-one', exists: false, usedBy: ['alpha'] },
      { name: 'openai', exists: true, usedBy: ['alpha'] },
    ]);
    const text = JSON.stringify(body);
    expect(text).not.toContain(VALUE);
    expect(text).not.toContain('openai-secret-value-1');
  });
  it('PUT needs admin; stores the value; never echoes it; audits without it', async () => {
    expect((await call('/api/secrets/new-one', { method: 'PUT', json: { value: VALUE } })).status).toBe(401);
    for (const s of ['read', 'run', 'config'] as Scope[]) expect((await call('/api/secrets/new-one', { method: 'PUT', scope: s, json: { value: VALUE } })).status, s).toBe(403);
    expect(vault.has('new-one')).toBe(false);
    const res = await call('/api/secrets/New-One', { method: 'PUT', scope: 'admin', json: { value: VALUE } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(vault.data.get('new-one')).toBe(VALUE);
    const rows = auditRows().filter((r) => r.action === 'secret.set');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: 'new-one' });
    expect(rows[0]!.actor).toMatch(/^token:/);
    expect(JSON.stringify(rows)).not.toContain(VALUE);
    expect(dbDump()).not.toContain(VALUE);
  });
  it('PUT rejects bad names and bad bodies without echoing the value', async () => {
    for (const bad of ['con', 'a..b', '.hid', 'x'.repeat(65)]) {
      const r = await call(`/api/secrets/${bad}`, { method: 'PUT', scope: 'admin', json: { value: VALUE } });
      expect(r.status, bad).toBe(400);
      expect(await r.text()).not.toContain(VALUE);
    }
    for (const body of [{ value: 5 }, { value: '' }, { value: VALUE, extra: 1 }, {}, { value: 'x'.repeat(20000) }]) {
      const r = await call('/api/secrets/ok-name', { method: 'PUT', scope: 'admin', json: body });
      expect(r.status, JSON.stringify(body).slice(0, 40)).toBe(400);
      expect(await r.text()).not.toContain(VALUE);
    }
    expect(vault.has('ok-name')).toBe(false);
    expect(auditRows().filter((r) => r.action === 'secret.set')).toHaveLength(0);
  });
  it('DELETE needs admin and confirm=true; audits; 404 when unknown', async () => {
    expect((await call('/api/secrets/openai', { method: 'DELETE', scope: 'config' })).status).toBe(403);
    expect((await call('/api/secrets/openai', { method: 'DELETE', scope: 'admin' })).status).toBe(400);
    expect((await call('/api/secrets/openai?confirm=false', { method: 'DELETE', scope: 'admin' })).status).toBe(400);
    expect(vault.has('openai')).toBe(true);
    const ok = await call('/api/secrets/openai?confirm=true', { method: 'DELETE', scope: 'admin' });
    expect(ok.status).toBe(200);
    expect(vault.has('openai')).toBe(false);
    expect((await call('/api/secrets/openai?confirm=true', { method: 'DELETE', scope: 'admin' })).status).toBe(404);
    const rows = auditRows().filter((r) => r.action === 'secret.rm');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: 'openai' });
  });
  it('no response of the secrets routes ever contains a stored value, including errors', async () => {
    await vault.set('leaky', VALUE);
    for (const r of [await call('/api/secrets', { scope: 'admin' }), await call('/api/secrets/leaky', { method: 'PUT', scope: 'admin', json: { value: VALUE + '2' } }), await call('/api/secrets/leaky?confirm=true', { method: 'DELETE', scope: 'admin' })]) {
      expect(await r.text()).not.toContain(VALUE);
    }
  });
  it('openapi documents the three routes with the right scopes', () => {
    const doc = buildOpenApiDocument(app as never) as { paths: Record<string, Record<string, { 'x-scope'?: string }>> };
    expect(doc.paths['/api/secrets']?.get?.['x-scope']).toBe('config');
    expect(doc.paths['/api/secrets/{name}']?.put?.['x-scope']).toBe('admin');
    expect(doc.paths['/api/secrets/{name}']?.delete?.['x-scope']).toBe('admin');
    expect(JSON.stringify(doc)).not.toContain(VALUE);
  });
  it('docs/openapi.json is up to date with the routes', () => {
    const file = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'docs', 'openapi.json'), 'utf8')) as { paths: Record<string, unknown> };
    expect(Object.keys(file.paths)).toContain('/api/secrets');
    expect(Object.keys(file.paths)).toContain('/api/secrets/{name}');
  });
});

describe('services.secrets.check', () => {
  it('reports which refs of an automation resolve, without values', async () => {
    const r = await svc.secrets.check('alpha');
    expect(r).toEqual([
      { env: 'API_KEY', ref: 'wincred:openai', ok: true },
      { env: 'OTHER', ref: 'wincred:Missing-One', ok: false },
    ]);
    expect(JSON.stringify(r)).not.toContain('openai-secret-value-1');
    await expect(svc.secrets.check('nope')).rejects.toThrow(/unknown automation/);
  });
});

describe('MCP', () => {
  async function client(scope: Scope): Promise<Client> {
    const c = new Client({ name: 't', version: '0' });
    const hostFetch = (url: string | URL, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      headers.set('host', '127.0.0.1:4747');
      return Promise.resolve(app.request(String(url), { ...init, headers })) as Promise<Response>;
    };
    await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:4747/mcp'), {
      fetch: hostFetch as typeof fetch, requestInit: { headers: { authorization: `Bearer ${tokens[scope]}` } },
    }));
    return c;
  }
  it('has exactly one secrets tool, read-only, names only', async () => {
    expect(MCP_TOOL_NAMES.filter((n) => /secret/i.test(n))).toEqual(['list_secrets']);
    const c = await client('config');
    const tools = (await c.listTools()).tools;
    const t = tools.find((x) => x.name === 'list_secrets');
    expect(t?.annotations?.readOnlyHint).toBe(true);
    await vault.set('mcp-one', VALUE);
    const res = await c.callTool({ name: 'list_secrets', arguments: {} });
    const text = (res.content as { text: string }[]).map((x) => x.text).join('');
    expect(JSON.parse(text)).toEqual(expect.arrayContaining([{ name: 'mcp-one', exists: true, usedBy: [] }]));
    expect(text).not.toContain(VALUE);
    for (const tool of tools) expect(tool.inputSchema.properties ?? {}).not.toHaveProperty('value');
    await c.close();
  });
  it('is hidden from read-only tokens', async () => {
    const c = await client('read');
    expect((await c.listTools()).tools.map((x) => x.name)).not.toContain('list_secrets');
    await c.close();
  });
});
