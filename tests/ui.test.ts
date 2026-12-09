import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import type { AppConfig } from '../src/config.js';
import { createServices } from '../src/services/index.js';
import { createApp } from '../src/api/app.js';
import { resolveStatic } from '../src/api/ui.js';

let dir: string;
let db: Db;
let app: Hono<any>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-ui-'));
  mkdirSync(join(dir, 'ui', 'assets'), { recursive: true });
  writeFileSync(join(dir, 'ui', 'index.html'), '<!doctype html><title>spa</title>');
  writeFileSync(join(dir, 'ui', 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, 'secret.txt'), 'top secret');
  db = openDb(':memory:');
  migrate(db);
  const config = { dataDir: join(dir, 'data'), automationsDir: join(dir, 'a'), documentsDir: join(dir, 'docs'), port: 4747, tz: 'UTC', globalConcurrency: 2, logRetentionDays: 30 } as AppConfig;
  const engine = new Engine({ db, config, manifests: () => [], now: () => new Date(), start: (() => { throw new Error('no'); }) as never, newId: () => 'r1' });
  const services = createServices({ db, config, engine, manifests: () => [], now: () => new Date() });
  app = createApp({ services, engine, db, config, uiDir: join(dir, 'ui') });
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const get = (path: string, host = '127.0.0.1:4747') => app.request(path, { headers: { host } });

describe('UI static serving', () => {
  it('serves index.html at / without long caching', async () => {
    const r = await get('/');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/html');
    expect(r.headers.get('cache-control')).toBe('no-cache');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(await r.text()).toContain('spa');
  });
  it('falls back to index.html for SPA routes', async () => {
    const r = await get('/automations');
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('spa');
  });
  it('serves hashed assets as immutable', async () => {
    const r = await get('/assets/app-abc123.js');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('javascript');
    expect(r.headers.get('cache-control')).toContain('immutable');
  });
  it('returns 404 for a missing asset instead of HTML', async () => {
    const r = await get('/assets/missing.js');
    expect(r.status).toBe(404);
    expect((r.headers.get('content-type') ?? '')).toContain('json');
  });
  it('never falls back to HTML under /api or /mcp', async () => {
    const r = await get('/api/nope');
    expect(r.status).toBe(401); // a autenticação continua à frente
    const m = await get('/mcp');
    expect(m.status).not.toBe(200);
  });
  it('applies the Host check to UI requests too', async () => {
    expect((await get('/', 'evil.example')).status).toBe(403);
    expect((await get('/assets/app-abc123.js', 'evil.example')).status).toBe(403);
  });
  it('refuses directory traversal (plain, encoded, backslash, NUL)', async () => {
    for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/../../secret.txt', '/%2e%2e%2fsecret.txt', '/..%5csecret.txt', '/a%00b']) {
      const r = await get(p);
      expect(await r.text()).not.toContain('top secret');
      expect([400, 404, 200]).toContain(r.status);
      if (r.status === 200) expect(r.headers.get('content-type')).toContain('html'); // só a SPA, nunca o ficheiro
    }
  });
  it('resolveStatic rejects escapes', () => {
    const root = join(dir, 'ui');
    expect(resolveStatic(root, '/../secret.txt')).toBeUndefined();
    expect(resolveStatic(root, '/%2e%2e/secret.txt')).toBeUndefined();
    expect(resolveStatic(root, '/a%5cb')).toBeUndefined();
    expect(resolveStatic(root, '/index.html')).toBe(join(root, 'index.html'));
  });
  it('does not serve files outside the UI dir through a junction/symlink', async () => {
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'leak.txt'), 'outside secret');
    symlinkSync(outside, join(dir, 'ui', 'linked'), 'junction');
    const r = await get('/linked/leak.txt');
    expect(r.status).toBe(404);
    expect(await r.text()).not.toContain('outside secret');
  });
  it('POST to a UI path is not served', async () => {
    const r = await app.request('/', { method: 'POST', headers: { host: '127.0.0.1:4747' } });
    expect(r.status).toBe(404);
  });
});
