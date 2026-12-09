import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { runSecret, readStdinValue } from '../src/cli/secret.js';
import { createSecretsService } from '../src/services/secrets.js';
import { createSecretResolver } from '../src/secrets/resolver.js';
import type { Manifest } from '../src/manifest/schema.js';
import { createMemVault } from './helpers/memvault.js';
import { Readable } from 'node:stream';

const VALUE = 'cli-Secret-Value-Q7';
let db: Db;
let out: string[];
let err: string[];
let vault: ReturnType<typeof createMemVault>;
let svc: ReturnType<typeof createSecretsService>;
const settings = new Map<string, string>();
const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
const manifest = { id: 'alpha', secrets: { API_KEY: 'wincred:have', OTHER: 'wincred:gone' } } as unknown as Manifest;
const audit = () => db.prepare('SELECT actor, action, target, detail FROM audit_log ORDER BY id').all() as { actor: string; action: string; target: string; detail: string | null }[];

beforeEach(() => {
  db = openDb(':memory:'); migrate(db);
  out = []; err = []; settings.clear();
  vault = createMemVault({ have: 'have-value-123' });
  svc = createSecretsService({
    deps: { vault, resolver: createSecretResolver({ providers: { wincred: vault } }) },
    manifests: () => [manifest],
    audit: (actor, action, target, detail) => { db.prepare('INSERT INTO audit_log (ts, actor, action, target, detail) VALUES (?,?,?,?,?)').run('t', actor, action, target, detail === undefined ? null : JSON.stringify(detail)); },
  });
});
afterEach(() => db.close());
const run = (args: string[], value = VALUE) => runSecret(args, { service: svc, readValue: async () => value, settings: { get: (k) => settings.get(k), set: (k, v) => { settings.set(k, v); } } }, io);

describe('heyauto secret', () => {
  it('set reads the value from the reader, stores it, audits without the value, prints no value', async () => {
    expect(await run(['set', 'My-Key'])).toBe(0);
    expect(vault.data.get('my-key')).toBe(VALUE);
    expect(out.join('\n')).not.toContain(VALUE);
    expect(err.join('\n')).not.toContain(VALUE);
    expect(audit()).toEqual([{ actor: 'cli', action: 'secret.set', target: 'my-key', detail: null }]);
  });
  it('never accepts the value as an argument (any form) and stores nothing', async () => {
    for (const args of [['set', 'k', VALUE], ['set', 'k', '--value', VALUE], ['set', 'k', `--value=${VALUE}`], ['set', '--value', VALUE]]) {
      out.length = 0; err.length = 0;
      expect(await run(args), JSON.stringify(args)).toBe(2);
      expect(vault.has('k')).toBe(false);
      expect(err.join('\n')).not.toContain(VALUE);
      expect(out.join('\n')).not.toContain(VALUE);
    }
    expect(audit()).toEqual([]);
  });
  it('set rejects bad names and empty values', async () => {
    expect(await run(['set', '../x'])).toBe(2);
    expect(await run(['set', 'ok'], '')).toBe(1);
    expect(vault.has('ok')).toBe(false);
  });
  it('list shows names and state only', async () => {
    await vault.set('zeta', VALUE);
    expect(await run(['list'])).toBe(0);
    const text = out.join('\n');
    expect(text).toMatch(/gone\s+MISSING\s+alpha/);
    expect(text).toMatch(/have\s+stored\s+alpha/);
    expect(text).toMatch(/zeta\s+stored/);
    expect(text).not.toContain(VALUE);
    expect(text).not.toContain('have-value-123');
  });
  it('rm removes and audits; unknown name exits 1', async () => {
    expect(await run(['rm', 'have'])).toBe(0);
    expect(vault.has('have')).toBe(false);
    expect(await run(['rm', 'have'])).toBe(1);
    expect(audit().map((a) => `${a.actor}:${a.action}:${a.target}`)).toEqual(['cli:secret.rm:have']);
  });
  it('check says which refs of an automation resolve, exit 1 if any does not', async () => {
    expect(await run(['check', 'alpha'])).toBe(1);
    const text = out.join('\n');
    expect(text).toMatch(/API_KEY\s+wincred:have\s+ok/);
    expect(text).toMatch(/OTHER\s+wincred:gone\s+FAILED/);
    expect(text).not.toContain('have-value-123');
    await vault.set('gone', 'now-here-123');
    out.length = 0;
    expect(await run(['check', 'alpha'])).toBe(0);
    expect(await run(['check', 'nope'])).toBe(1);
  });
  it('config stores the bws path and token ref (allow-listed keys only) and audits', async () => {
    expect(await run(['config', '--bws-path', 'C:\\Tools\\bws.exe', '--bws-token-ref', 'my-bws'])).toBe(0);
    expect(settings.get('secrets.bws_path')).toBe('C:\\Tools\\bws.exe');
    expect(settings.get('secrets.bws_token_ref')).toBe('my-bws');
    expect(await run(['config', '--bws-token-ref', '../x'])).toBe(2);
    expect(await run(['config', '--other', 'x'])).toBe(2);
    for (const bad of ['', 'bws', 'bws.exe', '.\\bws.exe', 'tools\\bws.exe']) {
      expect(await run(['config', '--bws-path', bad]), JSON.stringify(bad)).toBe(2);
    }
    // UNC, `\\?\` e `\\.\` (qualquer caminho a começar por duas barras): recusados, sem tocar na rede
    const net = [String.raw`\\server\share\bws.exe`, '//server/share/bws.exe', String.raw`\\?\C:\Tools\bws.exe`, String.raw`\\.\C:\Tools\bws.exe`, String.raw`\\?\UNC\server\share\bws.exe`, String.raw`\/server/share/bws.exe`];
    for (const bad of net) expect(await run(['config', '--bws-path', bad]), bad).toBe(2);
    // só .exe
    for (const bad of ['C:\\Tools\\bws', 'C:\\Tools\\bws.cmd', 'C:\\Tools\\bws.bat', 'C:\\Tools\\bws.com']) expect(await run(['config', '--bws-path', bad]), bad).toBe(2);
    expect(await run(['config', '--bws-path', 'C:\\Tools\\BWS.EXE'])).toBe(0);
    expect(await run(['config', '--bws-path', 'C:\\Tools\\bws.exe'])).toBe(0);
    expect(settings.get('secrets.bws_path')).toBe('C:\\Tools\\bws.exe');
    out.length = 0;
    expect(await run(['config'])).toBe(0);
    expect(out.join('\n')).toContain('bws.exe');
  });
  it('usage on unknown subcommands', async () => {
    expect(await run([])).toBe(2);
    expect(await run(['wat'])).toBe(2);
  });
});

describe('readStdinValue', () => {
  it('reads all of stdin, strips one trailing newline, keeps inner ones', async () => {
    expect(await readStdinValue(Readable.from([Buffer.from('a\nb\r\n')]) as never)).toBe('a\nb');
    expect(await readStdinValue(Readable.from([Buffer.from('plain')]) as never)).toBe('plain');
  });
  it('refuses input larger than the limit', async () => {
    await expect(readStdinValue(Readable.from([Buffer.alloc(20000, 97)]) as never)).rejects.toThrow(/too large/);
  });
});
