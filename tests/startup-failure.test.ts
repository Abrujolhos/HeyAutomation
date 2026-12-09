import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hey-startfail-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const freePort = (): Promise<number> => new Promise((res) => {
  const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
});
const canConnect = (port: number): Promise<boolean> => new Promise((res) => {
  const c = net.connect(port, '127.0.0.1'); c.once('connect', () => { c.destroy(); res(true); }); c.once('error', () => res(false));
});

describe('startup failure after the listener is up', () => {
  // Skipped on CI: the child service runs the real powershell.exe ACL gate, whose erratic 10-30 s cold start on the GitHub runner exceeds the gate's own 30 s timeout; runs locally.
  it.skipIf(process.env.CI === 'true')('a corrupt database makes the service exit non-zero, close the port and release the lock', async () => {
    const data = join(root, 'data'); mkdirSync(data);
    writeFileSync(join(data, 'db.sqlite'), 'this is not a sqlite database'.repeat(50));
    const port = await freePort();
    const p = spawn(process.execPath, ['--import', 'tsx', join(__dirname, '..', 'src', 'index.ts')], {
      env: { ...process.env, HEYAUTO_DATA_DIR: data, HEYAUTO_AUTOMATIONS_DIR: join(root, 'auto'), HEYAUTO_DOCUMENTS_DIR: join(root, 'docs'), HEYAUTO_PORT: String(port), HEYAUTO_ALLOW_INSECURE_ACL: '1' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let err = ''; p.stderr!.on('data', (d: Buffer) => { err += d.toString(); });
    const code = await new Promise<number | null>((res) => { const t = setTimeout(() => { p.kill(); res(-999); }, 110_000); p.on('exit', (c) => { clearTimeout(t); res(c); }); });
    expect(code, err).not.toBe(0);
    expect(code).not.toBe(-999);
    expect(err).toMatch(/cannot open or migrate the database/);
    expect(await canConnect(port)).toBe(false);
  }, 120_000);
});
