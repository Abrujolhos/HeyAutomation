import { describe, expect, it } from 'vitest';
import { createSerialRunner } from '../ui/src/serialRunner.js';

function deferred() {
  let resolve!: () => void;
  const p = new Promise<void>((r) => { resolve = r; });
  return { p, resolve };
}

describe('createSerialRunner', () => {
  it('drops normal requests made while one is in flight', async () => {
    const gate = deferred(); let calls = 0;
    const run = createSerialRunner(async () => { calls++; await gate.p; });
    const first = run();
    void run(); void run();
    gate.resolve(); await first;
    expect(calls).toBe(1);
  });
  it('a final request made during an in-flight one runs once right after it', async () => {
    const gates = [deferred(), deferred()]; let calls = 0;
    const run = createSerialRunner(async () => { await gates[calls++]!.p; });
    const first = run();
    void run(true); void run(true);
    gates[0]!.resolve();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(calls).toBe(2);
    gates[1]!.resolve(); await first;
    expect(calls).toBe(2);
  });
  it('still releases the lock when the task throws', async () => {
    let n = 0;
    const run = createSerialRunner(async () => { n++; if (n === 1) throw new Error('x'); });
    await expect(run()).rejects.toThrow('x');
    await run();
    expect(n).toBe(2);
  });
});
