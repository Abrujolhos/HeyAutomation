import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseEventLine } from '../src/runner/events.js';

const T = path.resolve(import.meta.dirname, '..', 'templates', 'automations');

function run(id: string, env: Record<string, string>) {
  const out = mkdtempSync(path.join(tmpdir(), 'heyauto-ex-'));
  const r = spawnSync(process.execPath, ['run.mjs'], {
    cwd: path.join(T, id), encoding: 'utf8',
    env: { ...process.env, HEYAUTO_MODE: 'draft', HEYAUTO_SINCE: '2026-12-08T10:00:00.000Z', HEYAUTO_OUT_DIR: out, ...env },
  });
  return { r, out, events: r.stdout.split('\n').map(parseEventLine).filter((e) => e !== null) };
}

describe('example automations', () => {
  it('hello-heartbeat writes one report in OUT_DIR, emits summary and output, and is idempotent per window', () => {
    const a = run('hello-heartbeat', {});
    expect(a.r.status).toBe(0);
    expect(a.events.map((e) => e.type)).toEqual(expect.arrayContaining(['summary', 'output']));
    const files = readdirSync(a.out);
    expect(files).toHaveLength(1);
    expect(readFileSync(path.join(a.out, files[0] as string), 'utf8')).toContain('2026-12-08T10:00:00.000Z');
    const b = run('hello-heartbeat', { HEYAUTO_OUT_DIR: a.out });
    expect(b.r.status).toBe(0);
    expect(readdirSync(a.out)).toEqual(files);
    rmSync(a.out, { recursive: true, force: true });
    rmSync(b.out, { recursive: true, force: true });
  });

  it('failure-demo exits non-zero with a clear message on stderr', () => {
    const a = run('failure-demo', {});
    expect(a.r.status).not.toBe(0);
    expect(a.r.stderr).toContain('failure-demo');
    rmSync(a.out, { recursive: true, force: true });
  });
});
