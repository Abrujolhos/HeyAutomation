import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aclProblems, checkAcl, icaclsArgs, icaclsCommand, insecureEntries, readAcls, type AclEntry } from '../src/security/acl.js';

const ME = 'S-1-5-21-1-2-3-1001';
const FULL = 0x1f01ff;
const READ = 0x1200a9;
const MODIFY = 0x1301bf;
const e = (sid: string, rights: number, path = 'D:\\HeyAutomation'): AclEntry => ({ path, sid, identity: sid, rights });

describe('insecureEntries', () => {
  it('passes only SYSTEM, Administrators and the current user', () => {
    expect(insecureEntries([e('S-1-5-18', FULL), e('S-1-5-32-544', FULL), e(ME, FULL), e('S-1-3-0', 0x10000000)], ME)).toEqual([]);
  });
  it('flags Write/Modify/FullControl for anyone else (Everyone, Users, Authenticated Users)', () => {
    const bad = [e('S-1-1-0', MODIFY), e('S-1-5-32-545', 0x2), e('S-1-5-11', FULL), e('S-1-5-21-9-9-9-1002', 0x40000)];
    expect(insecureEntries(bad, ME)).toHaveLength(4);
  });
  it('ignores read-only entries for others', () => {
    expect(insecureEntries([e('S-1-5-32-545', READ), e('S-1-1-0', READ)], ME)).toEqual([]);
  });
});

describe('checkAcl gate', () => {
  const read = (entries: AclEntry[]) => () => ({ user: ME, entries });
  it('refuses when someone else can write, with a pointer to harden-acl.ps1', () => {
    const g = checkAcl(['D:\\HeyAutomation'], {}, read([e('S-1-5-11', MODIFY)]), 'win32');
    expect(g.allow).toBe(false);
    expect(g.messages.join('\n')).toMatch(/harden-acl\.ps1/);
  });
  it('HEYAUTO_ALLOW_INSECURE_ACL=1 allows with a loud warning', () => {
    const g = checkAcl(['D:\\HeyAutomation'], { HEYAUTO_ALLOW_INSECURE_ACL: '1' }, read([e('S-1-5-11', MODIFY)]), 'win32');
    expect(g.allow).toBe(true);
    expect(g.messages[0]).toMatch(/WARNING.*INSECURE/);
  });
  it('only the exact value 1 overrides', () => {
    expect(checkAcl(['x'], { HEYAUTO_ALLOW_INSECURE_ACL: 'true' }, read([e('S-1-1-0', FULL)]), 'win32').allow).toBe(false);
  });
  it('a clean ACL passes silently; other platforms skip the check', () => {
    expect(checkAcl(['x'], {}, read([e('S-1-5-18', FULL), e(ME, FULL)]), 'win32')).toMatchObject({ allow: true, messages: [] });
    expect(checkAcl(['x'], {}, () => { throw new Error('not called'); }, 'linux').allow).toBe(true);
  });
});

// CI skip: real powershell.exe on the GitHub runner has erratic 10-30 s cold starts; runs locally.
describe.runIf(process.platform === 'win32' && process.env.CI !== 'true')('Windows', () => {
  it('readAcls reads a real directory through Get-Acl', () => {
    const d = mkdtempSync(join(tmpdir(), 'heyauto-acl-'));
    try {
      const r = readAcls([join(d, 'not-yet-created')]);
      expect(r.user).toMatch(/^S-1-5-/);
      expect(r.entries.length).toBeGreaterThan(0);
      expect(r.entries[0]).toMatchObject({ sid: expect.stringMatching(/^S-1-/), rights: expect.any(Number) });
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);

  it('the printed icacls command parses to the same arguments in PowerShell and in cmd', () => {
    const d = mkdtempSync(join(tmpdir(), 'heyauto-acl-'));
    try {
      const argv = join(d, 'argv.js');
      writeFileSync(argv, 'console.log(JSON.stringify(process.argv.slice(2)));');
      const root = 'D:\\HeyAutomation';
      const expected = icaclsArgs(root, ME);
      expect(expected).toContain('*S-1-5-18:(OI)(CI)F');
      const printed = icaclsCommand(root, ME);
      expect(printed).toMatch(/^icacls "D:\\HeyAutomation" "\/inheritance:r" "\/grant:r" "\*S-1-5-18:\(OI\)\(CI\)F" "\*S-1-5-32-544:\(OI\)\(CI\)F" "\*S-1-5-21-1-2-3-1001:\(OI\)\(CI\)F"$/);
      const asNode = printed.replace(/^icacls/, `node "${argv}"`);
      const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', asNode], { encoding: 'utf8' });
      expect(JSON.parse(ps.stdout)).toEqual(expected);
      const cmd = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${asNode}"`], { encoding: 'utf8', windowsVerbatimArguments: true });
      expect(JSON.parse(cmd.stdout)).toEqual(expected);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);
});

// CI skip: real powershell.exe on the GitHub runner has erratic 10-30 s cold starts; runs locally.
describe.runIf(process.platform === 'win32' && process.env.CI !== 'true')('PowerShell scripts', () => {
  // A parent PowerShell 7 exports a PSModulePath that breaks Get-Acl in Windows PowerShell 5.1 (same as the service).
  const envWithoutPsModulePath = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));
  const scripts = join(import.meta.dirname, '..', 'scripts');
  const ps = (args: string[], env: Record<string, string> = {}) =>
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], { encoding: 'utf8', env: { ...envWithoutPsModulePath(), ...env } });

  it('every .ps1 parses', () => {
    for (const f of ['acl-check.ps1', 'harden-acl.ps1', 'install-logon-task.ps1', 'start.ps1', 'open.ps1', 'uninstall-logon-task.ps1', 'stop.ps1']) {
      const r = ps(['-Command', `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${join(scripts, f)}', [ref]$null, [ref]$e); if ($e) { $e | ForEach-Object { $_.Message }; exit 1 }`]);
      expect(r.stdout + r.stderr, f).toBe('');
      expect(r.status, f).toBe(0);
    }
  }, 60_000);

  it('harden-acl.ps1 without -Apply only prints the SID-based commands', () => {
    const r = ps(['-File', join(scripts, 'harden-acl.ps1'), '-Root', join(tmpdir(), 'heyauto-never-created')]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('"*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"');
    expect(r.stdout).toContain('Not applied');
  }, 30_000);

  it('start.ps1 refuses a relative or missing node (no PATH lookup)', () => {
    const r = ps(['-File', join(scripts, 'start.ps1'), '-NodeExe', 'node']);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/absolute path/);
  }, 30_000);

  it('install-logon-task.ps1 -PrintOnly passes the absolute node to start.ps1 and registers nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'heyauto-inst-'));
    try {
      const r = ps(['-File', join(scripts, 'install-logon-task.ps1'), '-PrintOnly', '-NodePath', process.execPath, '-Root', root], { HEYAUTO_ALLOW_INSECURE_ACL: '1' });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain(`-NodeExe \`"${process.execPath}\`"`.replace(/`/g, ''));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('install-logon-task.ps1 rejects a non-node -NodePath', () => {
    const root = mkdtempSync(join(tmpdir(), 'heyauto-inst-'));
    try {
      const r = ps(['-File', join(scripts, 'install-logon-task.ps1'), '-PrintOnly', '-NodePath', 'C:\Windows\System32\cmd.exe', '-Root', root], { HEYAUTO_ALLOW_INSECURE_ACL: '1' });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/node\.exe/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('stop.ps1 refuses a foreign pid with exit code 2 and the reason on stderr', () => {
    const d = mkdtempSync(join(tmpdir(), 'heyauto-stop-'));
    try {
      writeFileSync(join(d, 'service.lock'), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      const r = ps(['-File', join(scripts, 'stop.ps1'), '-DataDir', d]);
      expect(r.status, r.stderr).toBe(2);
      expect(r.stderr).toMatch(/not the HeyAutomation node process/);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);

  it('open.ps1 does not open anything when no service.lock exists', () => {
    const d = mkdtempSync(join(tmpdir(), 'heyauto-open-'));
    try {
      const r = ps(['-File', join(scripts, 'open.ps1'), '-DataDir', d, '-NoOpen']);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/not running/);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('real paths (junctions)', () => {
  const win = (entries: (p: string) => AclEntry[]) => ({
    seen: [] as string[],
    read(paths: string[]) { this.seen.push(...paths); return { user: ME, entries: paths.flatMap(entries) }; },
  });

  it('checkAcl hands the REAL directory of a junction to the reader', () => {
    const root = mkdtempSync(join(tmpdir(), 'heyauto-junc-'));
    try {
      const target = join(root, 'real'); mkdirSync(target);
      const link = join(root, 'link'); symlinkSync(target, link, 'junction');
      const r = win(() => []);
      checkAcl([link], {}, (p) => r.read(p), 'win32');
      expect(r.seen).toEqual([realpathSync.native(target)]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('aclProblems flags a junction whose target is permissive and keys by the input path', () => {
    const root = mkdtempSync(join(tmpdir(), 'heyauto-junc-'));
    try {
      const target = join(root, 'real'); mkdirSync(target);
      const link = join(root, 'link'); symlinkSync(target, link, 'junction');
      const good = join(root, 'good'); mkdirSync(good);
      const realTarget = realpathSync.native(target);
      const r = win((p) => (p === realTarget ? [e('S-1-5-11', MODIFY, p)] : []));
      const m = aclProblems([link, good], {}, (p) => r.read(p), 'win32');
      expect(m.get(link)?.length).toBe(1);
      expect(m.has(good)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
