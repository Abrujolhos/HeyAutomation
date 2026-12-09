import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import net from 'node:net';
import { acquireSingleton, singletonPipeName, socketIsLive } from '../src/singleton.js';

let dir: string;
const kids: ChildProcess[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hey-lock-')); });
afterEach(() => {
  for (const k of kids.splice(0)) k.kill();
  rmSync(dir, { recursive: true, force: true });
});

const CHILD = join(__dirname, 'fixtures', 'lock-child.mts');
interface Kid { proc: ChildProcess; out: Promise<string> }
function startChild(at: number): Kid {
  const proc = spawn(process.execPath, ['--import', 'tsx', CHILD, dir, String(at)], { stdio: ['ignore', 'pipe', 'inherit'] });
  kids.push(proc);
  const out = new Promise<string>((res) => {
    let buf = '';
    proc.stdout!.on('data', (d: Buffer) => { buf += d.toString(); const line = buf.split('\n')[0]!.trim(); if (line) res(line); });
    proc.on('exit', () => res(buf.trim() || 'EXIT'));
  });
  return { proc, out };
}
const exited = (p: ChildProcess): Promise<void> => new Promise((r) => (p.exitCode !== null || p.signalCode ? r() : p.on('exit', () => r())));

describe('acquireSingleton', () => {
  it('second instance is refused while the first lives, and works again after release', async () => {
    const first = await acquireSingleton(dir);
    await expect(acquireSingleton(dir)).rejects.toThrow(/already running/);
    await first.release();
    const again = await acquireSingleton(dir);
    await again.release();
    expect(existsSync(join(dir, 'service.lock'))).toBe(false);
  });

  it('writes an informational pid file', async () => {
    const lock = await acquireSingleton(dir);
    expect(JSON.parse(readFileSync(join(dir, 'service.lock'), 'utf8')).pid).toBe(process.pid);
    await lock.release();
  });

  it('service.lock records the process start time (ISO) so stop.ps1 can tell a recycled pid', async () => {
    const lock = await acquireSingleton(dir);
    const info = JSON.parse(readFileSync(join(dir, 'service.lock'), 'utf8')) as { pid: number; startedAt: string };
    expect(info.startedAt).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    const expected = Date.now() - process.uptime() * 1000;
    expect(Math.abs(Date.parse(info.startedAt) - expected)).toBeLessThan(2000);
    await lock.release();
  });

  it('a stale pid file (leftover of a hard kill) never blocks: exclusion is the OS mutex', async () => {
    writeFileSync(join(dir, 'service.lock'), JSON.stringify({ pid: process.pid, bootMs: Date.now(), token: 'x' }));
    const lock = await acquireSingleton(dir);
    expect(JSON.parse(readFileSync(join(dir, 'service.lock'), 'utf8')).pid).toBe(process.pid);
    await lock.release();
  });

  it('a corrupt pid file does not block, and release never removes another owner pid file', async () => {
    writeFileSync(join(dir, 'service.lock'), 'not json');
    const lock = await acquireSingleton(dir);
    writeFileSync(join(dir, 'service.lock'), JSON.stringify({ pid: 1, token: 'other' }));
    await lock.release();
    expect(existsSync(join(dir, 'service.lock'))).toBe(true);
  });

  it('after the first process is hard-killed the second acquires immediately', async () => {
    const a = startChild(Date.now());
    expect(await a.out).toBe('ACQ');
    const b = startChild(Date.now());
    expect(await b.out).toBe('REF');
    a.proc.kill('SIGKILL');
    await exited(a.proc);
    const c = startChild(Date.now());
    expect(await c.out).toBe('ACQ');
  }, 120_000); // real tsx child starts are slow on CI runners

  it('three parallel starters: exactly one wins', async () => {
    for (let i = 0; i < 3; i++) {
      const d2 = mkdtempSync(join(tmpdir(), 'hey-race-'));
      const at = Date.now() + 6000; // barrier must outlast slow tsx start-up of the 3 children on CI
      const spawnOne = (): Kid => {
        const proc = spawn(process.execPath, ['--import', 'tsx', CHILD, d2, String(at)], { stdio: ['ignore', 'pipe', 'inherit'] });
        kids.push(proc);
        const out = new Promise<string>((res) => {
          let buf = '';
          proc.stdout!.on('data', (d: Buffer) => { buf += d.toString(); const line = buf.split('\n')[0]!.trim(); if (line) res(line); });
          proc.on('exit', () => res(buf.trim() || 'EXIT'));
        });
        return { proc, out };
      };
      const ks = [spawnOne(), spawnOne(), spawnOne()];
      const outs = await Promise.all(ks.map((k) => k.out));
      for (const k of ks) k.proc.kill();
      await Promise.all(ks.map((k) => exited(k.proc)));
      rmSync(d2, { recursive: true, force: true });
      expect(outs.filter((o) => o === 'ACQ')).toHaveLength(1);
      expect(outs.filter((o) => o === 'REF')).toHaveLength(2);
    }
  }, 120_000);
});

describe('socketIsLive', () => {
  it('true while a server listens on the name, false after it closes (orphan socket is removable)', async () => {
    const name = singletonPipeName(dir + '-probe');
    const srv = net.createServer((s) => s.destroy());
    await new Promise<void>((r) => srv.listen(name, r));
    expect(await socketIsLive(name)).toBe(true);
    await new Promise<void>((r) => srv.close(() => r()));
    expect(await socketIsLive(name)).toBe(false);
  });
  it('false for a name that never existed', async () => {
    expect(await socketIsLive(singletonPipeName(dir + '-none'))).toBe(false);
  });
});
