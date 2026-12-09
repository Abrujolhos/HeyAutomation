import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { mkdtempSync, rmSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import type { Manifest } from '../src/manifest/schema.js';
import type { AppConfig } from '../src/config.js';
import { startProcess } from '../src/runner/process.js';
import { createServices, type Services } from '../src/services/index.js';
import { createApp } from '../src/api/app.js';
import { createToken } from '../src/api/auth.js';
import { createSecretResolver } from '../src/secrets/resolver.js';
import { maskPatterns } from '../src/secrets/mask.js';
import { backupAutomations, backupDb, pruneBackups } from '../src/maintenance.js';
import { createMemVault } from './helpers/memvault.js';

const API = 'tok_live_9f8e7d6c5b4a/+=Q"x\\';
const CERT = '-----BEGIN CERTIFICATE-----\nMIIBsecretbodyline1ABC\nMIIBsecretbodyline2DEF\n-----END CERTIFICATE-----';
const script = join(import.meta.dirname, 'fixtures', 'scripts', 'leak-all.mjs');
const sha = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 16);

let dir: string;
let db: Db;
let app: Hono<any>;
let svc: Services;
let engine: Engine;
let token: string;
let seq: number;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-noleak-'));
  db = openDb(':memory:'); migrate(db);
  seq = 0;
  const config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 4747, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
  const vault = createMemVault({ 'api-token': API, 'cert-pem': CERT });
  const resolver = createSecretResolver({ providers: { wincred: vault } });
  const manifests: Manifest[] = [{
    id: 'leaky', name: 'leaky', description: 'leaks on purpose', kind: 'script', command: process.execPath, args: [script], cwd: dir, env: {}, external: false,
    triggers: [], sends_external: true, mode: 'draft_only', auto_confirmed: false, timeout_sec: 30,
    retry: { limit: 0, interval_sec: 60, jitter: 0 }, concurrency: 1, overlap: 'skip', locks: [],
    since: { max_window_hours: null }, catchup_window_hours: 24, secrets: { API_TOKEN: 'wincred:api-token', CERT_PEM: 'wincred:cert-pem' },
  }];
  engine = new Engine({ db, config, manifests: () => manifests, now: () => new Date(), start: startProcess, newId: () => `run${++seq}`, secrets: resolver });
  svc = createServices({ db, config, engine, manifests: () => manifests, secrets: { vault, resolver } });
  app = createApp({ services: svc, engine, db, config });
  token = (await createToken(db, 'all', ['admin'], new Date())).token;
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const get = async (path: string): Promise<string> => (await app.request(path, { headers: { host: '127.0.0.1:4747', authorization: `Bearer ${token}` } })).text();
const allFiles = (root: string): string[] => {
  const out: string[] = [];
  const walk = (d: string): void => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else out.push(p); } };
  try { walk(root); } catch { /* sem pasta */ }
  return out;
};

describe('no secret value appears anywhere after a run that tries to leak it', () => {
  it('log, events, DB, run files, REST and MCP responses are clean; the child did receive the values', async () => {
    const run = engine.enqueue('leaky', 'manual', { actor: 'test' });
    await engine.onIdle();

    const log = readFileSync(join(dir, 'data', 'logs', `${run.id}.log`), 'utf8');
    // prova de que o filho recebeu os dois valores (hash igual) e de que correu em draft
    expect(log).toContain(`received api=${sha(API)} cert=${sha(CERT)} mode=draft`);
    expect(log).toContain('***');
    const row = db.prepare('SELECT status, error FROM runs WHERE id = ?').get(run.id) as { status: string; error: string };
    expect(row.status).toBe('failed');
    expect(row.error).toBe('exit code 3: fatal: rejected ***');

    const needles = [...maskPatterns([API, CERT]), 'MIIBsecretbodyline1ABC', 'MIIBsecretbodyline2DEF', 'tok_live_9f8e7d6c5b4a'];
    const bodies: Record<string, string> = {
      log,
      db: (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
        .map((r) => JSON.stringify(db.prepare(`SELECT * FROM "${r.name}"`).all())).join('\n'),
      runs: await get('/api/runs'), run: await get(`/api/runs/${run.id}`), runlog: await get(`/api/runs/${run.id}/log?tail=500`),
      automations: await get('/api/automations'), automation: await get('/api/automations/leaky'), dashboard: await get('/api/dashboard'),
      audit: await get('/api/audit'), secrets: await get('/api/secrets'), queue: await get('/api/queue'), settings: await get('/api/settings'),
    };
    for (const f of allFiles(join(dir, 'data'))) bodies[`file:${f}`] = readFileSync(f, 'utf8');

    const hostFetch = (url: string | URL, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers); headers.set('host', '127.0.0.1:4747');
      return Promise.resolve(app.request(String(url), { ...init, headers })) as Promise<Response>;
    };
    const c = new Client({ name: 't', version: '0' });
    await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:4747/mcp'), { fetch: hostFetch as typeof fetch, requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    for (const [name, args] of [['get_run', { id: run.id }], ['get_run_log', { id: run.id, tail: 500 }], ['list_runs', {}], ['list_audit', {}], ['list_secrets', {}], ['list_automations', {}], ['get_automation', { id: 'leaky' }], ['get_dashboard', {}]] as const) {
      const r = await c.callTool({ name, arguments: args });
      bodies[`mcp:${name}`] = (r.content as { text: string }[]).map((x) => x.text).join('');
    }
    await c.close();

    expect(Object.keys(bodies).length).toBeGreaterThan(15);
    for (const [where, text] of Object.entries(bodies)) {
      for (const n of needles) expect(text.includes(n), `${where} contains a secret form`).toBe(false);
    }
    // os eventos foram guardados (mascarados), não perdidos
    expect(bodies.run).toContain('used ***');
  }, 60_000);

  it('backups never contain the secret vault or values', () => {
    const dataDir = join(dir, 'data');
    const secretsDir = join(dataDir, 'secrets');
    const autos = join(dir, 'a');
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.writeFileSync(join(secretsDir, 'k.bin'), 'blob');
    fs.mkdirSync(join(autos, 'x', 'secrets'), { recursive: true });
    fs.writeFileSync(join(autos, 'x', 'secrets', 'oops.txt'), API);
    fs.writeFileSync(join(autos, 'x', 'run.mjs'), 'ok');
    const backups = join(dataDir, 'backups');
    const t = new Date();
    backupDb(db, backups, t, { force: true });
    backupAutomations(autos, backups, t);
    pruneBackups(backups, 1);
    const files = allFiles(backups);
    expect(files.some((f) => /secrets|\.bin$/i.test(f.slice(backups.length)))).toBe(false);
    expect(files.some((f) => f.endsWith('run.mjs'))).toBe(true);
    for (const f of files) expect(readFileSync(f).includes(Buffer.from(API))).toBe(false);
    expect(fs.existsSync(join(secretsDir, 'k.bin'))).toBe(true);
  });
});
