import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { AclCache, aclProblems, currentUserSid, makePathGuard, readAcls, type AclEntry } from '../src/security/acl.js';
import { loadManifests } from '../src/manifest/loader.js';
import { runValidate } from '../src/cli/validate.js';

const ME = 'S-1-5-21-1-2-3-1001';
const MODIFY = 0x1301bf;
const bad = (p: string): AclEntry => ({ path: p, sid: 'S-1-5-11', identity: 'NT AUTHORITY\\Authenticated Users', rights: MODIFY });

let root: string;
let out: string[];
let err: string[];
const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'heyauto-guard-')); out = []; err = []; });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(id: string, extra: string, readme = true): string {
  const d = path.join(root, id);
  mkdirSync(d, { recursive: true });
  if (readme) writeFileSync(path.join(d, 'README.md'), '# x');
  writeFileSync(path.join(d, 'automation.yaml'), `id: ${id}\nname: ${id}\ndescription: d\ncommand: node\ntimeout_sec: 60\n${extra}`);
  return d;
}

describe('aclProblems: unreadable paths', () => {
  it('a path the reader reports as unreadable becomes a problem of that path only', () => {
    const read = () => ({ user: ME, entries: [] as AclEntry[], errors: [{ path: 'Z:\\', message: 'Cannot find drive' }] });
    const m = aclProblems(['Z:/nope/x', 'D:\\ok'], {}, read, 'win32');
    expect(m.get('Z:/nope/x')?.[0]?.error).toMatch(/Cannot find drive/);
    expect(m.has('D:\\ok')).toBe(false);
  });
  it('a reader that throws marks every path invalid instead of throwing', () => {
    const m = aclProblems(['a', 'b'], {}, () => { throw new Error('powershell failed'); }, 'win32');
    expect(m.size).toBe(2);
    expect([...m.values()][0]?.[0]?.error).toMatch(/powershell failed/);
  });
});

// CI skip: the GitHub Windows runner cannot load Microsoft.PowerShell.Security for Windows PowerShell 5.1 (Get-Acl fails); runs locally.
describe.runIf(process.platform === 'win32' && process.env.CI !== 'true')('readAcls on Windows: per-path try/catch', () => {
  it('a missing drive does not fail the read of the other paths', () => {
    const r = readAcls(['Z:\\nope', root]);
    expect(r.errors?.some((e) => e.path.toUpperCase().startsWith('Z:'))).toBe(true);
    expect(r.entries.some((e) => e.path === realpathSync.native(root))).toBe(true);
  }, 30_000);
});

describe('loadManifests with the ACL guard', () => {
  const guardWith = (read: (p: string[]) => { user: string; entries: AclEntry[]; errors?: { path: string; message: string }[] }) =>
    makePathGuard(new AclCache(), {}, read, 'win32');

  it('external automation with cwd on a missing drive is invalid, the others still load', () => {
    write('good', '');
    write('lost', 'external: true\ncwd: Z:/nope/x\n');
    const read = (paths: string[]) => ({
      user: ME, entries: [] as AclEntry[],
      errors: paths.filter((p) => p.toUpperCase().startsWith('Z:')).map((p) => ({ path: p, message: 'Cannot find drive Z' })),
    });
    const r = loadManifests(root, { pathProblems: guardWith(read) });
    expect(r.manifests.map((m) => m.id)).toEqual(['good']);
    expect(r.errors.find((e) => e.folder === 'lost')?.issues.join()).toMatch(/Cannot find drive Z/);
  });

  it('an absolute command on a missing drive is invalid, the others still load', () => {
    write('good', '');
    write('badcmd', 'command: Y:/tools/run.exe\nexternal: true\n');
    const read = (paths: string[]) => ({
      user: ME, entries: [] as AclEntry[],
      errors: paths.filter((p) => p.toUpperCase().startsWith('Y:')).map((p) => ({ path: p, message: 'Cannot find drive Y' })),
    });
    const r = loadManifests(root, { pathProblems: guardWith(read) });
    expect(r.manifests.map((m) => m.id)).toEqual(['good']);
    expect(r.errors.map((e) => e.folder)).toEqual(['badcmd']);
  });

  it('an absolute existing path in args (file or dir) is ACL-checked like the script path', () => {
    const data = path.join(root, '_data'); mkdirSync(data);
    const file = path.join(data, 'in.csv'); writeFileSync(file, 'a');
    write('good', '');
    write('viafile', `args: ["${file.replace(/\\/g, '/')}"]\n`);
    write('viaflag', `args: ["--out=${data.replace(/\\/g, '/')}"]\n`);
    write('missingarg', 'args: ["C:/definitely/not/here.txt"]\n');
    const realFile = realpathSync.native(file);
    const realData = realpathSync.native(data);
    const seen: string[] = [];
    const read = (paths: string[]) => { seen.push(...paths); return { user: ME, entries: paths.filter((p) => p === realFile || p === realData).map(bad) }; };
    const r = loadManifests(root, { pathProblems: guardWith(read) });
    expect(r.manifests.map((m) => m.id).sort()).toEqual(['good', 'missingarg']);
    const msgs = r.errors.map((e) => `${e.folder}: ${e.issues.join()}`).join('\n');
    expect(msgs).toMatch(/viafile: .*args\.0/);
    expect(msgs).toMatch(/viaflag: .*args\.0/);
    expect(seen.some((p) => p.toLowerCase().includes('definitely'))).toBe(false);
  });
});

describe('relative script/path args are ACL-checked against cwd', () => {
  it('node + relative script and ../ paths that exist are checked; missing ones are ignored', () => {
    const data = path.join(root, '_data'); mkdirSync(data);
    const script = path.join(data, 'run.mjs'); writeFileSync(script, 'a');
    write('rel', 'args: ["../_data/run.mjs"]\n');
    write('relocal', 'args: ["local.mjs", "--flag", "nope.txt"]\n');
    writeFileSync(path.join(root, 'relocal', 'local.mjs'), 'b');
    write('clean', 'args: ["missing.mjs"]\n');
    const realScript = realpathSync.native(script);
    const realLocal = realpathSync.native(path.join(root, 'relocal', 'local.mjs'));
    const read = (paths: string[]) => ({ user: ME, entries: paths.filter((p) => p === realScript || p === realLocal).map(bad) });
    const r = loadManifests(root, { pathProblems: makePathGuard(new AclCache(), {}, read, 'win32') });
    expect(r.manifests.map((m) => m.id)).toEqual(['clean']);
    const msgs = r.errors.map((e) => `${e.folder}: ${e.issues.join()}`).join('\n');
    expect(msgs).toMatch(/rel: .*args\.0/);
    expect(msgs).toMatch(/relocal: .*args\.0/);
  });
});

describe('ACL read cache', () => {
  it('reads each path once within the TTL, again after a folder mtime change or the TTL', () => {
    const dir = path.join(root, 'cached'); mkdirSync(dir);
    const real = realpathSync.native(dir);
    let reads = 0;
    const read = (paths: string[]) => { reads++; return { user: ME, entries: paths.map(bad) }; };
    let now = 1_000_000;
    const cache = new AclCache(5 * 60_000, () => now);
    const run = () => aclProblems([dir], {}, read, 'win32', cache);
    expect(run().get(dir)?.length).toBe(1);
    expect(run().get(dir)?.length).toBe(1);
    expect(reads).toBe(1);
    now += 4 * 60_000;
    run();
    expect(reads).toBe(1);
    now += 2 * 60_000;
    run();
    expect(reads).toBe(2);
    const t = new Date(Date.now() + 10_000);
    utimesSyncCompat(real, t);
    run();
    expect(reads).toBe(3);
  });
  it('only uncached paths reach the reader', () => {
    const a = path.join(root, 'a'); const b = path.join(root, 'b'); mkdirSync(a); mkdirSync(b);
    const seen: string[][] = [];
    const read = (paths: string[]) => { seen.push(paths); return { user: ME, entries: [] as AclEntry[] }; };
    const cache = new AclCache();
    aclProblems([a], {}, read, 'win32', cache);
    aclProblems([a, b], {}, read, 'win32', cache);
    expect(seen[1]).toEqual([realpathSync.native(b)]);
  });
});

describe('validate applies the same ACL guard', () => {
  it('reports the reason and exits 1; the override env lets it pass', () => {
    const d = write('open-one', '');
    const real = realpathSync.native(d);
    const read = (paths: string[]) => ({ user: ME, entries: paths.filter((p) => p === real).map(bad) });
    expect(runValidate(root, [], io, makePathGuard(new AclCache(), {}, read, 'win32'))).toBe(1);
    expect(err.join('\n')).toMatch(/acl: folder .* can write/);
    err = [];
    expect(runValidate(root, [], io, makePathGuard(new AclCache(), { HEYAUTO_ALLOW_INSECURE_ACL: '1' }, read, 'win32'))).toBe(0);
  });
});

import { utimesSync } from 'node:fs';
function utimesSyncCompat(p: string, t: Date): void { utimesSync(p, t, t); }

describe('AclCache eviction', () => {
  it('replaces the entry when the mtime changes and caps the total', () => {
    const cache = new AclCache(5 * 60_000, Date.now, 3);
    const dirs = [1, 2, 3, 4, 5].map((i) => { const d = path.join(root, `c${i}`); mkdirSync(d); return realpathSync.native(d); });
    for (const d of dirs) cache.set(d, { user: ME, entries: [] });
    expect(cache.size).toBe(3);
    expect(cache.get(dirs[0] as string)).toBeUndefined();
    expect(cache.get(dirs[4] as string)).toBeDefined();
    const last = dirs[4] as string;
    for (let i = 0; i < 5; i++) {
      const t = new Date(Date.now() + 10_000 * (i + 1));
      utimesSyncCompat(last, t);
      cache.set(last, { user: ME, entries: [] });
    }
    expect(cache.size).toBe(3);
  });
});

describe('args: URL, /flag: and @ forms', () => {
  it('extracts absolute paths from file URLs, /in:D:\ and @D:\ forms', () => {
    const data = path.join(root, '_data'); mkdirSync(data);
    const file = path.join(data, 'in.mjs'); writeFileSync(file, 'a');
    const fwd = file.split(path.sep).join('/');
    write('viaurl', `args: ["--import=file:///${fwd}"]\n`);
    write('viaflag', `args: ['/in:${file}']\n`);
    write('viaat', `args: ['@${file}']\n`);
    write('clean', '');
    const realFile = realpathSync.native(file);
    const read = (paths: string[]) => ({ user: ME, entries: paths.filter((p) => p === realFile).map(bad) });
    const r = loadManifests(root, { pathProblems: makePathGuard(new AclCache(), {}, read, 'win32') });
    expect(r.manifests.map((m) => m.id)).toEqual(['clean']);
    expect(r.errors.map((e) => e.folder).sort()).toEqual(['viaat', 'viaflag', 'viaurl']);
    expect(r.errors.every((e) => e.issues.join().startsWith('acl:'))).toBe(true);
  });
});

// CI skip: the GitHub Windows runner cannot load Microsoft.PowerShell.Security for Windows PowerShell 5.1 (Get-Acl fails); runs locally.
describe.runIf(process.platform === 'win32' && process.env.CI !== 'true')('non-ASCII paths on real ACLs (fail-closed)', () => {
  const sh = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
  let base: string;
  beforeEach(() => { mkdirSync('D:/Temp', { recursive: true }); base = mkdtempSync('D:/Temp/heyauto-acl-'); });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  for (const name of ['ação', 'Relatórios']) {
    it(`permissive folder "${name}" is a problem; clean after removing the grant`, () => {
      const dir = path.join(base, name); mkdirSync(dir);
      const me = currentUserSid();
      expect(me).toBeTruthy();
      const q = [dir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', `*${me}:(OI)(CI)F`];
      expect(sh('icacls', q).status).toBe(0);
      expect(aclProblems([dir], {}, readAcls, 'win32').size).toBe(0);
      expect(sh('icacls', [dir, '/grant', '*S-1-5-11:(OI)(CI)M']).status).toBe(0);
      const bad1 = aclProblems([dir], {}, readAcls, 'win32');
      expect(bad1.get(dir)?.length).toBeGreaterThan(0);
      expect(sh('icacls', [dir, '/remove', '*S-1-5-11']).status).toBe(0);
      expect(aclProblems([dir], {}, readAcls, 'win32').size).toBe(0);
    }, 60_000);
  }
});
