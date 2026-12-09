import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createBwsProvider } from '../src/secrets/bws.js';
import { AclCache, TAMPER_MASK, currentUserSid, icaclsArgs, makePathGuard, readAcls } from '../src/security/acl.js';
import { SecretError } from '../src/secrets/types.js';

const fake = join(import.meta.dirname, 'fixtures', 'bin', 'fake-bws.mjs');
const id = (n: string) => `123e4567-e89b-12d3-a456-42661417${n.padStart(4, '0')}`;
const SAFE = () => new Map<string, string>();
const signal = () => new AbortController().signal;
let dir: string;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function provider(over: Partial<Parameters<typeof createBwsProvider>[0]> = {}) {
  return createBwsProvider({
    binPath: () => process.execPath, argvPrefix: [fake], stateDir: join(dir, 'bws-state'),
    token: async () => 'tok-test-1234567890', pathGuard: SAFE, ancestorGuard: SAFE, ...over,
  });
}
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'heyauto-bws-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.CANARY_PARENT_ENV; });

describe('bws executable path gate', () => {
  const marker = () => join(dir, 'launched');
  const marking = () => {
    const script = join(dir, 'mark.mjs');
    writeFileSync(script, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker())}, 'x'); console.log(JSON.stringify({ value: 'v' }));`);
    return script;
  };
  const err = async (p: ReturnType<typeof provider>) => (await p.get(id('1'), signal()).then(() => null, (e: unknown) => e)) as Error | null;
  it('unconfigured (empty) path: provider unavailable, nothing launched', async () => {
    const e = await err(provider({ binPath: () => '', argvPrefix: [marking()] }));
    expect(e).toBeInstanceOf(SecretError);
    expect(e!.message).toBe('bws path not configured');
    expect(existsSync(marker())).toBe(false);
  });
  it('relative path (and bare "bws") is refused', async () => {
    for (const rel of ['bws', 'bws.exe', './bws', '..\\bws.exe']) {
      const e = await err(provider({ binPath: () => rel, argvPrefix: [marking()] }));
      expect(e!.message, rel).toMatch(/absolute/);
    }
    expect(existsSync(marker())).toBe(false);
  });
  it('a directory or a missing file is refused', async () => {
    mkdirSync(join(dir, 'adir.exe'));
    for (const bad of [join(dir, 'adir.exe'), join(dir, 'nope.exe')]) {
      const e = await err(provider({ binPath: () => bad, argvPrefix: [marking()] }));
      expect(e!.message, bad).toMatch(/bws: executable (not found|is not a file)/);
    }
    expect(existsSync(marker())).toBe(false);
  });
  it('insecure path (ACL guard): fails closed with "executable path not safe" and the executable is NOT launched', async () => {
    const seen: string[][] = [];
    const p = provider({ pathGuard: (paths) => { seen.push(paths); return new Map([[paths[0]!, 'Everyone can write']]); }, argvPrefix: [marking()] });
    const e = await err(p);
    expect(e!.message).toBe('bws: executable path not safe');
    expect(existsSync(marker())).toBe(false);
    expect(seen).toHaveLength(1);
    // o binário e a pasta dele passam pelo guarda
    expect(seen[0]!.map((x) => x.toLowerCase())).toContain(process.execPath.toLowerCase());
    expect(seen[0]!.map((x) => x.toLowerCase())).toContain(dirname(process.execPath).toLowerCase());
  });
  it('the guard runs before every launch', async () => {
    let calls = 0;
    const p = provider({ pathGuard: () => { calls++; return new Map(); } });
    await p.get(id('1'), signal());
    await p.get(id('1'), signal());
    expect(calls).toBe(2);
  });
  it('a guard that throws fails closed too', async () => {
    const e = await err(provider({ pathGuard: () => { throw new Error('boom'); }, argvPrefix: [marking()] }));
    expect(e!.message).toBe('bws: executable path not safe');
    expect(existsSync(marker())).toBe(false);
  });
  it('network, device and extended-length paths are refused before any filesystem access (no NTFS/NTLM lookup)', async () => {
    const bads = [String.raw`\\server\share\bws.exe`, '//server/share/bws.exe', String.raw`\\?\C:\Tools\bws.exe`, String.raw`\\.\C:\Tools\bws.exe`, String.raw`\\?\UNC\server\share\bws.exe`, String.raw`\/server/share/bws.exe`];
    for (const bad of bads) {
      // se chegasse ao realpath/stat o erro seria "not found" (ou demorava a resolver o servidor): a mensagem prova a ordem
      const e = await err(provider({ binPath: () => bad, argvPrefix: [marking()] }));
      expect(e, bad).toBeInstanceOf(SecretError);
      expect(e!.message, bad).toBe('bws: network and device paths are not allowed');
    }
    expect(existsSync(marker())).toBe(false);
  });
  it('only .exe is accepted (case-insensitive): extensionless, .cmd, .bat, .com are refused and not launched', async () => {
    for (const name of ['bws', 'bws.cmd', 'bws.bat', 'bws.com', 'bws.exe.cmd', 'bws.ps1']) {
      const f = join(dir, name);
      writeFileSync(f, 'x');
      const e = await err(provider({ binPath: () => f, argvPrefix: [marking()] }));
      expect(e!.message, name).toBe('bws: executable must be a .exe file');
    }
    expect(existsSync(marker())).toBe(false);
    // maiúsculas passam esta verificação (o gate de ACL e o resto continuam a aplicar-se)
    const up = join(dir, 'BWS.EXE');
    writeFileSync(up, 'x');
    const e = await err(provider({ binPath: () => up, argvPrefix: [marking()], pathGuard: () => new Map([['x', 'insecure']]) }));
    expect(e!.message).toBe('bws: executable path not safe');
  });
  it('a .exe that is a symlink/junction target with another extension is refused (the real path is checked too)', async () => {
    const target = join(dir, 'real.cmd');
    writeFileSync(target, 'x');
    const link = join(dir, 'link.exe');
    try { symlinkSync(target, link, 'file'); } catch { return; /* sem privilégio de symlink: não aplicável */ }
    const e = await err(provider({ binPath: () => link, argvPrefix: [marking()] }));
    expect(e!.message).toBe('bws: executable must be a .exe file');
    expect(existsSync(marker())).toBe(false);
  });
  it('uses realpathSync.native (same as the ACL gate)', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'secrets', 'bws.ts'), 'utf8');
    expect(src).toMatch(/realpathSync\.native/);
    expect(src).not.toMatch(/realpathSync\(/);
  });
  it('every ancestor up to the drive root goes through the guard; an unsafe grandparent fails closed', async () => {
    const seen: string[][] = [];
    const exe = join(dir, 'a', 'b', 'bws.exe');
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(exe, 'x');
    const real = realpathSync.native(exe);
    const expected: string[] = [];
    for (let d = dirname(dirname(real)); ; d = dirname(d)) { expected.push(d); if (dirname(d) === d) break; }
    expect(expected.length).toBeGreaterThan(2);
    const ok = provider({ binPath: () => exe, argvPrefix: [marking()], ancestorGuard: (paths) => { seen.push(paths); return new Map([[paths[0]!, 'x']]); } });
    await err(ok);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.map((x) => x.toLowerCase())).toEqual(expected.map((x) => x.toLowerCase()));
    rmSync(marker(), { force: true });
    const grand = dirname(dirname(real));
    const e = await err(provider({ binPath: () => exe, argvPrefix: [marking()], ancestorGuard: (paths) => new Map(paths.filter((x) => x.toLowerCase() === grand.toLowerCase()).map((x) => [x, 'Everyone can write'] as [string, string])) }));
    expect(e!.message).toBe('bws: executable path not safe');
    expect(existsSync(marker())).toBe(false);
    const e2 = await err(provider({ binPath: () => exe, argvPrefix: [marking()], ancestorGuard: () => { throw new Error('boom'); } }));
    expect(e2!.message).toBe('bws: executable path not safe');
    expect(existsSync(marker())).toBe(false);
  });
});

// ACL real (sem mock): pastas temporárias sob D:/Temp, com `icacls`. Só em Windows e se D:/Temp existir.
const REAL_ROOT = 'D:/Temp';
// CI skip: real powershell.exe on the GitHub runner has erratic 10-30 s cold starts; runs locally.
const canReal = process.platform === 'win32' && process.env.CI !== 'true' && existsSync(REAL_ROOT);
describe.runIf(canReal)('bws executable path gate with the REAL ACL guard (no mock)', () => {
  let base: string;
  const AUTH_USERS = '*S-1-5-11';
  const grant = (p: string): void => {
    const r = spawnSync('icacls', [p, '/grant', `${AUTH_USERS}:(OI)(CI)M`], { encoding: 'utf8', windowsHide: true, shell: false });
    if (r.status !== 0) throw new Error(`icacls failed: ${r.stdout}${r.stderr}`);
  };
  const lock = (p: string): void => {
    const sid = currentUserSid();
    if (!sid) throw new Error('no sid');
    const r = spawnSync('icacls', icaclsArgs(p, sid), { encoding: 'utf8', windowsHide: true, shell: false });
    if (r.status !== 0) throw new Error(`icacls failed: ${r.stdout}${r.stderr}`);
  };
  const marker = () => join(base, 'launched');
  const realProvider = (bin: string) => {
    const script = join(base, 'mark.mjs');
    writeFileSync(script, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker())}, 'x');`);
    return createBwsProvider({ binPath: () => bin, argvPrefix: [script], stateDir: join(base, 'st'), token: async () => 't' });
  };
  beforeEach(() => { base = mkdtempSync(join(REAL_ROOT, 'heyauto-bws-acl-')); });
  afterEach(() => { spawnSync('icacls', [base, '/grant', `${currentUserSid() ?? 'S-1-5-32-544'}:(OI)(CI)F`], { windowsHide: true, shell: false }); rmSync(base, { recursive: true, force: true }); });

  it('a folder writable by Authenticated Users (parent of the .exe) is refused and nothing is launched', async () => {
    const d = join(base, 'tools');
    mkdirSync(d);
    const exe = join(d, 'bws.exe');
    writeFileSync(exe, 'x');
    grant(d);
    const e = await realProvider(exe).get(id('1'), signal()).then(() => null, (x: unknown) => x as Error);
    expect(e).toBeInstanceOf(SecretError);
    expect(e!.message).toBe('bws: executable path not safe');
    expect(existsSync(marker())).toBe(false);
  });
  it('a grandparent that other users can modify is detected by the real ancestor guard (a locked sub-tree does not hide it)', () => {
    const outer = join(base, 'outer');
    const inner = join(outer, 'inner');
    mkdirSync(inner, { recursive: true });
    writeFileSync(join(inner, 'bws.exe'), 'x');
    lock(inner);                 // ficheiro e pasta-mãe fechados...
    grant(outer);                // ...mas a avó deixa outros apagar/renomear `inner`
    const g = makePathGuard(new AclCache(), process.env, readAcls, 'win32', TAMPER_MASK);
    const real = realpathSync.native(join(inner, 'bws.exe'));
    const problems = g([dirname(dirname(real))]);
    expect([...problems.keys()].map((k) => k.toLowerCase())).toContain(dirname(dirname(real)).toLowerCase());
    // e o strict guard (ficheiro + pasta-mãe) sozinho NÃO a veria: é por isso que os antecessores têm de ser verificados
    expect(makePathGuard()([real, dirname(real)]).size).toBe(0);
  });
});

describe('bws provider (fake executable)', () => {
  it('reads value from the JSON of stdout and passes the token only via BWS_ACCESS_TOKEN', async () => {
    expect(await provider().get(id('1'), signal())).toBe('value-for-tok-test-1234567890');
  });
  it('multi-line values survive', async () => {
    expect(await provider().get(id('8'), signal())).toBe('multi\nline\nvalue-xyz');
  });
  it('minimal environment: no inherited vars except SystemRoot/PATH, token and config file', async () => {
    process.env.CANARY_PARENT_ENV = 'leak';
    process.env.SOME_API_KEY = 'leak2';
    const info = JSON.parse(await provider().get(id('6'), signal())) as { keys: string[]; config: string | null };
    delete process.env.SOME_API_KEY;
    // o próprio Windows acrescenta estes ao criar o processo; o resto do ambiente do serviço não passa
    const allowed = new Set(['BWS_ACCESS_TOKEN', 'BWS_CONFIG_FILE', 'PATH', 'SystemRoot', 'PATHEXT', 'HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'SYSTEMDRIVE', 'TEMP', 'TMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'COMPUTERNAME']);
    // Windows: nomes de variáveis em maiúsculas/minúsculas variam; comparar sem distinguir
    const extra = info.keys.filter((k) => !new Set([...allowed].map((a) => a.toUpperCase())).has(k.toUpperCase()));
    expect(extra).toEqual([]);
    expect(info.keys).not.toContain('CANARY_PARENT_ENV');
    expect(info.keys).not.toContain('SOME_API_KEY');
    expect(info.keys.map((k) => k.toUpperCase())).toContain('BWS_ACCESS_TOKEN');
  });
  it('points bws at a config file inside the state dir with state_dir (no --state-dir flag exists)', async () => {
    const info = JSON.parse(await provider().get(id('6'), signal())) as { config: string };
    expect(info.config).toBe(join(dir, 'bws-state', 'config'));
    const cfg = readFileSync(info.config, 'utf8');
    expect(cfg).toContain('[profiles.default]');
    expect(cfg).toContain('state_dir');
    expect(cfg).toContain('bws-state');
    expect(cfg).not.toContain('tok-test');
  });
  it('rejects refs that are not a UUID without spawning anything', async () => {
    let spawned = false;
    const p = provider({ token: async () => { spawned = true; return 't'; } });
    for (const bad of ['', 'abc', '../../x', `${id('1')} --extra`, `${id('1')}\n`]) {
      await expect(p.get(bad, signal())).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(spawned).toBe(false);
  });
  it('fails closed on non-zero exit, bad JSON, missing or empty value; stdout/stderr never reach the error', async () => {
    const p = provider();
    for (const n of ['3', '4', '5', '7', '9']) {
      const err = await p.get(id(n), signal()).then(() => null, (e: unknown) => e);
      expect(err, n).toBeInstanceOf(SecretError);
      expect((err as Error).message).not.toMatch(/canary|tok-test|not json/);
    }
  });
  it('times out and kills the process', async () => {
    const pidfile = join(dir, 'pid');
    const p = createBwsProvider({
      binPath: () => process.execPath, argvPrefix: [fake], stateDir: join(dir, 'bws-state'),
      token: async () => 'tok', pathGuard: SAFE, ancestorGuard: SAFE, timeoutMs: 600, extraEnv: { FAKE_BWS_PIDFILE: pidfile },
    });
    const t0 = Date.now();
    await expect(p.get(id('2'), signal())).rejects.toMatchObject({ code: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(5000);
    await new Promise((r) => setTimeout(r, 400));
    if (existsSync(pidfile)) expect(alive(Number(readFileSync(pidfile, 'utf8')))).toBe(false);
  });
  it('an aborted signal kills it too', async () => {
    const ac = new AbortController();
    const p = provider();
    const pr = p.get(id('2'), ac.signal);
    setTimeout(() => ac.abort(), 200);
    await expect(pr).rejects.toBeInstanceOf(SecretError);
  });
  it('a missing binary fails with a clear, value-free error', async () => {
    const p = provider({ binPath: () => join(dir, 'nonexistent-bws.exe'), argvPrefix: [] });
    const err = await p.get(id('1'), signal()).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SecretError);
    expect((err as Error).message).toMatch(/bws/);
  });
  it('a failing token lookup fails closed', async () => {
    const p = provider({ token: async () => { throw new Error('no token'); } });
    await expect(p.get(id('1'), signal())).rejects.toBeInstanceOf(SecretError);
  });
  it('never uses `bws run` and uses shell:false', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'secrets', 'bws.ts'), 'utf8');
    expect(src).not.toMatch(/['"]run['"]/);
    expect(src).toMatch(/shell:\s*false/);
  });
});
