import { describe, expect, it } from 'vitest';
import { makeFatalHandler } from '../src/fatal.js';

function setup(withShutdown: boolean, shutdownImpl: () => Promise<void> = async () => undefined) {
  const logs: string[] = []; const exits: number[] = []; const codes: number[] = []; const whys: string[] = [];
  const h = makeFatalHandler({
    log: (m) => logs.push(m),
    shutdown: () => (withShutdown ? async (why: string) => { whys.push(why); await shutdownImpl(); } : undefined),
    exit: (c) => exits.push(c), setExitCode: (c) => codes.push(c), forceAfterMs: 30,
  });
  return { h, logs, exits, codes, whys };
}

describe('makeFatalHandler', () => {
  it('logs, sets exit code 1 and runs the normal shutdown once', async () => {
    const s = setup(true);
    s.h('uncaughtException', 'boom');
    await new Promise((r) => setTimeout(r, 5));
    expect(s.logs).toEqual(['uncaughtException: boom']);
    expect(s.codes).toEqual([1]);
    expect(s.whys).toEqual(['uncaughtException']);
    expect(s.exits).toEqual([]);
  });
  it('a second error during shutdown forces exit(1)', () => {
    const s = setup(true, () => new Promise(() => undefined));
    s.h('uncaughtException', 'a');
    s.h('unhandledRejection', 'b');
    expect(s.exits).toEqual([1]);
    expect(s.whys).toHaveLength(1);
  });
  it('exits straight away when shutdown is not set up yet', () => {
    const s = setup(false);
    s.h('unhandledRejection', 'early');
    expect(s.exits).toEqual([1]);
  });
  it('forces exit when the shutdown never finishes', async () => {
    const s = setup(true, () => new Promise(() => undefined));
    s.h('uncaughtException', 'hang');
    await new Promise((r) => setTimeout(r, 80));
    expect(s.exits).toEqual([1]);
  });
  it('forces exit when the shutdown itself rejects', async () => {
    const s = setup(true, () => Promise.reject(new Error('x')));
    s.h('uncaughtException', 'e');
    await new Promise((r) => setTimeout(r, 5));
    expect(s.exits).toEqual([1]);
  });
});
