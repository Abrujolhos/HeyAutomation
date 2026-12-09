import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { killProcessGroup, startProcess, type HeyEvent, type RunProcessOptions } from '../src/runner/process.js';
import { parseEventLine } from '../src/runner/events.js';

const script = (name: string) => join(import.meta.dirname, 'fixtures', 'scripts', name);
const env = (): Record<string, string> => Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;

let dir: string;
let logFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'heyauto-proc-'));
  logFile = join(dir, 'run.log');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function opts(name: string, extra: Partial<RunProcessOptions> = {}, args: string[] = []): RunProcessOptions {
  return {
    command: process.execPath,
    args: [script(name), ...args],
    cwd: dir,
    env: env(),
    timeoutSec: 10,
    logFile,
    onEvent: () => {},
    ...extra,
  };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('startProcess', () => {
  it('reports exit code 0 and 1', async () => {
    const ok = await startProcess(opts('ok.mjs')).result;
    expect(ok.exitCode).toBe(0);
    expect(ok.timedOut).toBe(false);
    expect(ok.cancelled).toBe(false);
    expect(ok.truncated).toBe(false);
    expect(readFileSync(logFile, 'utf8')).toContain('hello');
    const fail = await startProcess(opts('fail.mjs')).result;
    expect(fail.exitCode).toBe(1);
    expect(readFileSync(logFile, 'utf8')).toContain('boom');
    expect(fail.stderrLine).toContain('boom');
    expect(ok.stderrLine).toBeUndefined();
  });

  it('timeout kills the process and sets timedOut', async () => {
    const t0 = Date.now();
    const r = await startProcess(opts('sleep.mjs', { timeoutSec: 1 })).result;
    expect(r.timedOut).toBe(true);
    expect(r.cancelled).toBe(false);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('cancel kills grandchildren', async () => {
    const pidFile = join(dir, 'grandchild.pid');
    const h = startProcess(opts('spawn-child.mjs', {}, [pidFile]));
    for (let i = 0; i < 100 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(pidFile)).toBe(true);
    const grandPid = Number(readFileSync(pidFile, 'utf8'));
    expect(alive(grandPid)).toBe(true);
    try {
      await h.cancel('test');
      const r = await h.result;
      expect(r.cancelled).toBe(true);
      expect(h.pid && alive(h.pid)).toBeFalsy();
      let gone = false;
      for (let i = 0; i < 40 && !gone; i++) {
        gone = !alive(grandPid);
        if (!gone) await new Promise((res) => setTimeout(res, 50));
      }
      expect(gone).toBe(true);
    } finally {
      if (alive(grandPid)) process.kill(grandPid, 'SIGKILL');
    }
  });

  it('events are parsed and also kept in the log', async () => {
    const events: HeyEvent[] = [];
    await startProcess(opts('events.mjs', { onEvent: (e) => events.push(e) })).result;
    expect(events).toEqual([
      { type: 'progress', pct: 50, message: 'metade' },
      { type: 'output', kind: 'file', path: 'C:/x/a.pdf', title: 'Invoice' },
      { type: 'summary', text: 'feito' },
    ]);
    const log = readFileSync(logFile, 'utf8');
    expect(log).toContain('::heyauto::{"type":"progress"');
    expect(log).toContain('::heyauto::{"type":"summary"');
  });

  it('invalid event line is ignored', () => {
    expect(parseEventLine('::heyauto::{not json')).toBeNull();
    expect(parseEventLine('::heyauto::{"type":"desconhecido"}')).toBeNull();
    expect(parseEventLine('::heyauto::{"type":"progress"}')).toBeNull();
    expect(parseEventLine('::heyauto::{"type":"output","kind":"x","title":"t"}')).toBeNull();
    expect(parseEventLine('just text')).toBeNull();
    expect(parseEventLine('::heyauto::{"type":"summary","text":"ok"}')).toEqual({ type: 'summary', text: 'ok' });
  });

  it('big output is truncated at maxLogBytes and flagged', async () => {
    const r = await startProcess(opts('big-output.mjs', { maxLogBytes: 10_000 })).result;
    expect(r.truncated).toBe(true);
    expect(r.exitCode).toBe(0);
    const size = statSync(logFile).size;
    expect(size).toBeLessThan(10_000 + 400);
    expect(readFileSync(logFile, 'utf8')).toMatch(/truncated/i);
  });

  it('unicode output (ção, €) is preserved in the log', async () => {
    await startProcess(opts('unicode.mjs')).result;
    const log = readFileSync(logFile, 'utf8');
    expect(log).toContain('ação ção € ✓');
    expect(log).toContain('erro: preço 5€');
  });

  it('output without trailing newline is flushed at exit', async () => {
    const small = join(dir, 'nonl.mjs');
    writeFileSync(small, "process.stdout.write('sem quebra final');");
    await startProcess({ ...opts('ok.mjs'), args: [small] }).result;
    expect(readFileSync(logFile, 'utf8')).toContain('sem quebra final');
  });

  it('passes UTF-8 env for python and keeps the given env', async () => {
    const f = join(dir, 'env.mjs');
    writeFileSync(f, "console.log(process.env.PYTHONUTF8, process.env.PYTHONIOENCODING, process.env.HEYAUTO_X);");
    await startProcess({ ...opts('ok.mjs', { env: { ...env(), HEYAUTO_X: 'v' } }), args: [f] }).result;
    expect(readFileSync(logFile, 'utf8')).toContain('1 utf-8 v');
  });

  it('spawn that throws synchronously resolves with exitCode null and logs the failure', async () => {
    const cmd = await startProcess({ ...opts('ok.mjs'), command: join(dir, 'x.cmd'), args: [] }).result;
    expect(cmd.exitCode).toBeNull();
    expect(cmd.timedOut).toBe(false);
    expect(readFileSync(logFile, 'utf8')).toContain('[heyauto] failed to start:');
    const nul = await startProcess({ ...opts('ok.mjs'), command: 'bad\0cmd', args: [] }).result;
    expect(nul.exitCode).toBeNull();
    expect(readFileSync(logFile, 'utf8')).toContain('[heyauto] failed to start:');
  });

  it('control lines are still written after truncation', async () => {
    const f = join(dir, 'longline.mjs');
    writeFileSync(f, "process.stdout.write('a'.repeat(5000) + '\\n'); setInterval(() => {}, 1000);");
    const r = await startProcess({ ...opts('ok.mjs', { maxLogBytes: 1000, timeoutSec: 1 }), args: [f] }).result;
    expect(r.truncated).toBe(true);
    expect(r.timedOut).toBe(true);
    const log = readFileSync(logFile, 'utf8');
    expect(log).toContain('log truncated');
    expect(log).toContain('[heyauto] timeout after 1s');
  });

  it('64K cut does not split a surrogate pair', async () => {
    const f = join(dir, 'emoji.mjs');
    writeFileSync(f, "process.stdout.write('a'.repeat(65535) + '\u{1F600}');");
    await startProcess({ ...opts('ok.mjs'), args: [f] }).result;
    const log = readFileSync(logFile, 'utf8');
    expect(log).toContain('\u{1F600}');
    expect(log).not.toContain('\uFFFD');
  });
});

describe('killProcessGroup (injected kill)', () => {
  it('SIGTERMs the group, waits, then SIGKILLs only if the group is still alive', async () => {
    const calls: string[] = [];
    const kill = (pid: number, sig: NodeJS.Signals | 0) => { calls.push(`${pid}:${sig}`); };
    await killProcessGroup(42, kill, 30, 5);
    expect(calls[0]).toBe('-42:SIGTERM');
    expect(calls.at(-1)).toBe('-42:SIGKILL');
  });
  it('does not SIGKILL when the group exits after SIGTERM', async () => {
    const calls: string[] = [];
    let dead = false;
    const kill = (pid: number, sig: NodeJS.Signals | 0) => {
      calls.push(`${pid}:${sig}`);
      if (sig === 'SIGTERM') dead = true;
      else if (sig === 0 && dead) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    };
    await killProcessGroup(7, kill, 200, 5);
    expect(calls).toEqual(['-7:SIGTERM', '-7:0', '-7:0']);
  });
});
