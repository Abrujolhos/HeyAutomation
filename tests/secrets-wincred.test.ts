import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWincredVault, POWERSHELL_PATH } from '../src/secrets/wincred.js';
import { SecretError } from '../src/secrets/types.js';

const win = process.platform === 'win32';
const signal = () => new AbortController().signal;
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'heyauto-wincred-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('wincred (platform independent)', () => {
  it('refuses to protect or read outside Windows with a clear error', async () => {
    const v = createWincredVault({ dir, platform: 'linux' });
    await expect(v.set('x', 'value-123456')).rejects.toThrow(/só funciona em Windows/);
    await expect(v.get('x', signal())).rejects.toThrow(/só funciona em Windows/);
  });
  it('validates names before touching the disk', async () => {
    const v = createWincredVault({ dir, platform: 'linux' });
    for (const bad of ['../x', 'a/b', 'con', '..', '']) {
      await expect(v.set(bad, 'value-123456')).rejects.toThrow(/invalid secret name/);
      await expect(v.get(bad, signal())).rejects.toThrow(/invalid secret name/);
      expect(() => v.remove(bad)).toThrow(/invalid secret name/);
    }
    expect(readdirSync(dir)).toEqual([]);
  });
  it('list, has and remove work on the blob files', () => {
    writeFileSync(join(dir, 'alpha.bin'), 'x');
    writeFileSync(join(dir, 'beta.bin'), 'x');
    writeFileSync(join(dir, 'notes.txt'), 'x');
    writeFileSync(join(dir, '.tmp-1'), 'x');
    const v = createWincredVault({ dir, platform: 'linux' });
    expect(v.list()).toEqual(['alpha', 'beta']);
    expect(v.has('ALPHA')).toBe(true);
    expect(v.has('gamma')).toBe(false);
    expect(v.remove('alpha')).toBe(true);
    expect(v.remove('alpha')).toBe(false);
    expect(v.list()).toEqual(['beta']);
  });
  it('list on a missing folder is empty', () => {
    expect(createWincredVault({ dir: join(dir, 'nope'), platform: 'linux' }).list()).toEqual([]);
  });
});

// CI skip: real powershell.exe on the GitHub runner has erratic 10-30 s cold starts; runs locally.
describe.skipIf(!win || process.env.CI === 'true')('wincred DPAPI (Windows only)', () => {
  it('round-trips unicode, quotes and multi-line values; the blob is not plaintext', async () => {
    const v = createWincredVault({ dir, timeoutMs: 60_000 }); // cold PowerShell start can exceed the 20 s default on slow machines
    // Each set/get is one PowerShell cold start (10-14 s on the CI runner): keep the calls few.
    const values = ['ação €uro "q" \'s\' $x `y` %PATH% \\ end\nline2\r\nline3', 'x'.repeat(5000)];
    for (const [i, val] of values.entries()) {
      await v.set(`k${i}`, val);
      expect(await v.get(`k${i}`, signal())).toBe(val);
      const blob = readFileSync(join(dir, `k${i}.bin`));
      expect(blob.includes(Buffer.from(val.slice(0, 12)))).toBe(false);
      expect(blob.toString('latin1')).not.toContain(val.slice(0, 12));
    }
    expect(v.list()).toEqual(['k0', 'k1']);
  }, 180_000);

  it('overwrites atomically and leaves no temp files', async () => {
    const v = createWincredVault({ dir, timeoutMs: 60_000 });
    await v.set('same', 'first-value-1');
    await v.set('same', 'second-value-2');
    expect(await v.get('same', signal())).toBe('second-value-2');
    expect(readdirSync(dir)).toEqual(['same.bin']);
  }, 180_000);

  it('is case-insensitive on names (stored lower case)', async () => {
    const v = createWincredVault({ dir });
    await v.set('MixedCase', 'value-abcdef');
    expect(readdirSync(dir)).toEqual(['mixedcase.bin']);
    expect(await v.get('MIXEDCASE', signal())).toBe('value-abcdef');
  }, 30_000);

  it('uses the System32 PowerShell by absolute path, no profile, and never passes the value in argv', async () => {
    const calls: { cmd: string; args: string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
    const spy = ((cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv }) => {
      calls.push({ cmd, args: [...args], env: opts.env });
      return (spawn as unknown as (...a: unknown[]) => ReturnType<typeof spawn>)(cmd, args, opts);
    }) as unknown as typeof spawn;
    const v = createWincredVault({ dir, spawnImpl: spy });
    const secret = 'argv-canary-9f8e7d6c';
    await v.set('c', secret);
    await v.get('c', signal());
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.cmd).toBe(POWERSHELL_PATH);
      expect(c.cmd.toLowerCase()).toContain('\\system32\\');
      expect(c.args).toContain('-NoProfile');
      expect(c.args).toContain('-NonInteractive');
      expect(JSON.stringify(c.args)).not.toContain(secret);
      expect(Buffer.from(c.args[c.args.length - 1] ?? '', 'base64').toString('utf16le')).not.toContain(secret);
      expect(JSON.stringify(c.env)).not.toContain(secret);
    }
  }, 30_000);

  it('reports not_found and corrupted blobs without leaking anything', async () => {
    const v = createWincredVault({ dir });
    await expect(v.get('missing', signal())).rejects.toMatchObject({ code: 'not_found' });
    writeFileSync(join(dir, 'broken.bin'), Buffer.from('not a dpapi blob'));
    const err = await v.get('broken', signal()).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SecretError);
    expect((err as Error).message).not.toMatch(/not a dpapi blob/);
  }, 30_000);

  it('rejects empty and oversized values', async () => {
    const v = createWincredVault({ dir });
    await expect(v.set('e', '')).rejects.toThrow(/empty/);
    await expect(v.set('big', 'x'.repeat(16 * 1024 + 1))).rejects.toThrow(/too large/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('abort kills the helper and rejects', async () => {
    const v = createWincredVault({ dir });
    await v.set('a', 'value-abcdef');
    const ac = new AbortController();
    ac.abort();
    await expect(v.get('a', ac.signal)).rejects.toBeInstanceOf(SecretError);
  }, 30_000);
});
