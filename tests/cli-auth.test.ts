import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openDb, migrate, type Db } from '../src/db/db.js';
import { runInit } from '../src/cli/init.js';
import { workspaceRoot } from '../src/config.js';
import { runToken } from '../src/cli/token.js';
import { checkPassword, verifyToken } from '../src/api/auth.js';

let db: Db;
let out: string[];
let err: string[];
const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
const asker = (...answers: string[]) => { const q = [...answers]; return async () => q.shift() ?? ''; };

beforeEach(() => { db = openDb(':memory:'); migrate(db); out = []; err = []; });
afterEach(() => db.close());

describe('cli init and token', () => {
  it('init creates the user once, asks twice, refuses short or mismatched passwords', async () => {
    expect(await runInit(db, [], asker('short', 'short'), io)).toBe(1);
    expect(await runInit(db, [], asker('long enough password', 'different password!'), io)).toBe(1);
    expect(await runInit(db, [], asker('long enough password', 'long enough password'), io)).toBe(0);
    expect(await checkPassword(db, 'admin', 'long enough password')).toBe(true);
    expect(await runInit(db, [], asker('another long password', 'another long password'), io)).toBe(1); // já existe
    expect(await runInit(db, ['--reset'], asker('another long password', 'another long password'), io)).toBe(0);
    expect(await checkPassword(db, 'admin', 'another long password')).toBe(true);
    expect(out.join('\n')).not.toContain('another long password');
  });

  it('init prints the configured port, not a hard-coded one', async () => {
    expect(await runInit(db, [], asker('long enough password', 'long enough password'), io, { port: 5151 })).toBe(0);
    expect(out.join(' ')).toContain('http://127.0.0.1:5151/');
    expect(out.join(' ')).not.toContain('4747');
  });

  it('token create shows the secret once; list never shows it; revoke works and is audited', async () => {
    expect(await runToken(db, ['create', 'claude', '--scopes', 'read,run'], io)).toBe(0);
    const secret = out[1] as string;
    expect(secret).toMatch(/^hat_[0-9a-f]{16}_/);
    out.length = 0;
    expect(await runToken(db, ['list'], io)).toBe(0);
    expect(out.join('\n')).toContain('claude');
    expect(out.join('\n')).not.toContain(secret.slice('hat_'.length + 16 + 1));
    expect(verifyToken(db, secret, new Date())?.actor).toMatch(/^token:claude#[0-9a-f]{16}$/);
    const id = secret.split('_')[1] as string;
    expect(await runToken(db, ['revoke', id], io)).toBe(0);
    expect(verifyToken(db, secret, new Date())).toBeUndefined();
    expect(await runToken(db, ['revoke', id], io)).toBe(1);
    expect(await runToken(db, ['create', 'x', '--scopes', 'root'], io)).toBe(2);
    expect(await runToken(db, ['create', '../bad'], io)).toBe(2);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'token.revoke'").get()).toEqual({ n: 1 });
  });

  it('token create writes an audit row (actor cli) without the secret', async () => {
    await runToken(db, ['create', 'aud', '--scopes', 'read,run'], io);
    const secret = out[1] as string;
    const id = secret.split('_')[1] as string;
    const rows = db.prepare("SELECT actor, action, target, detail FROM audit_log WHERE action = 'token.create'").all() as { actor: string; target: string; detail: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actor).toBe('cli');
    expect(rows[0]?.target).toBe(id);
    expect(JSON.parse(rows[0]?.detail ?? '{}')).toEqual({ name: 'aud', scopes: ['read', 'run'] });
    expect(JSON.stringify(rows)).not.toContain(secret.slice('hat_'.length + 16 + 1));
  });

  it('init prints (does not run) a PowerShell-safe icacls command with SIDs, and points to harden-acl.ps1', async () => {
    await runInit(db, [], asker('long enough password', 'long enough password'), io);
    const text = out.join('\n');
    expect(text).toContain(`icacls "${workspaceRoot()}" "/inheritance:r" "/grant:r" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"`);
    expect(text).not.toContain('%USERNAME%');
    expect(text).toContain('harden-acl.ps1');
  });

  it('a token created without --scopes only gets read', async () => {
    await runToken(db, ['create', 'plain'], io);
    expect(verifyToken(db, out[1] as string, new Date())?.scopes).toEqual(new Set(['read']));
  });
});
