import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startProcess, type HeyEvent } from '../src/runner/process.js';

const script = join(import.meta.dirname, 'fixtures', 'scripts', 'leak.mjs');
const baseEnv = (): Record<string, string> => Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
let dir: string;
let logFile: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'heyauto-mask-')); logFile = join(dir, 'run.log'); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

async function run(mode: string, secret: string, maskValues: string[] = [secret]) {
  const events: HeyEvent[] = [];
  const r = await startProcess({
    command: process.execPath, args: [script, mode], cwd: dir, env: { ...baseEnv(), LEAK: secret },
    timeoutSec: 10, logFile, onEvent: (e) => events.push(e), maskValues,
  }).result;
  return { r, events, log: readFileSync(logFile, 'utf8') };
}

const SECRETS = ['sup3r-s3cret-TOKEN-value', 'p@ss $^.*+?()[]{}|\ "q" \'s\' ção €', 'abcdef'];

describe('startProcess masks secret values', () => {
  for (const s of SECRETS) {
    it(`log: plain and split writes (${s.slice(0, 8)}...)`, async () => {
      for (const mode of ['plain', 'split', 'tail']) {
        const { log } = await run(mode, s);
        expect(log, mode).not.toContain(s);
        expect(log, mode).toContain('***');
      }
    });
  }
  it('a value split across chunks is masked', async () => {
    const { log } = await run('split', 'sup3r-s3cret-TOKEN-value');
    expect(log).toBe('pre *** post\n');
  });
  it('multi-line value split in three writes is masked, also line by line', async () => {
    const v = 'first-line-secret\nsecond-line-secret\nthird-line-secret';
    const { log } = await run('split-multi', v);
    expect(log).not.toContain('first-line-secret');
    expect(log).not.toContain('second-line-secret');
    expect(log).not.toContain('third-line-secret');
  });
  it('multi-line value printed at once', async () => {
    const v = 'aaaaaa-secret\nbbbbbb-secret';
    const { log } = await run('plain', v);
    expect(log).toBe('token=*** ok\n');
  });
  it('stderr: the log, the error line used for the run and the result never contain the value', async () => {
    const s = 'sup3r-s3cret-TOKEN-value';
    const { r, log } = await run('stderr', s);
    expect(r.exitCode).toBe(1);
    expect(r.stderrLine).toBe('fatal: cannot use ***');
    expect(log).not.toContain(s);
    expect(JSON.stringify(r)).not.toContain(s);
  });
  it('events are masked before they reach onEvent', async () => {
    const s = 'sup3r-s3cret-TOKEN-value';
    const a = await run('event', s);
    expect(JSON.stringify(a.events)).not.toContain(s);
    expect(a.events).toEqual([{ type: 'summary', text: 'done with ***' }]);
    const b = await run('event-output', s);
    expect(JSON.stringify(b.events)).not.toContain(s);
    expect(JSON.stringify(b.events)).not.toContain(encodeURIComponent(s));
  });
  it('a trailing partial prefix of the value is not lost when the process ends', async () => {
    const { log } = await run('prefix-tail', 'sup3r-s3cret-TOKEN-value');
    expect(log).toBe('end sup3\n');
  });
  it('values under 6 characters are not masked; no values means no change', async () => {
    expect((await run('plain', 'abc12')).log).toBe('token=abc12 ok\n');
    expect((await run('plain', 'sup3r-s3cret-TOKEN-value', [])).log).toContain('sup3r-s3cret');
  });
});
