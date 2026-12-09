import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureWorkspaceGuard } from '../src/workspace.js';

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'wsguard-'));
  dirs.push(d);
  return d;
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function ancestorHasGit(dir: string): boolean {
  for (let d = dir; ; d = path.dirname(d)) {
    if (existsSync(path.join(d, '.git'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

describe('ensureWorkspaceGuard', () => {
  it.skipIf(ancestorHasGit(tmpdir()))('creates private/ and a catch-all .gitignore, no warnings for a clean dir', () => {
    const root = tmp();
    const { warnings } = ensureWorkspaceGuard(root);
    expect(existsSync(path.join(root, 'private'))).toBe(true);
    expect(readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('*\n');
    expect(warnings).toEqual([]);
  });

  it('never overwrites an existing .gitignore', () => {
    const root = tmp();
    writeFileSync(path.join(root, '.gitignore'), 'custom\n');
    ensureWorkspaceGuard(root);
    expect(readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('custom\n');
  });

  it('warns when the root is inside a git work tree', () => {
    const repo = tmp();
    mkdirSync(path.join(repo, '.git'));
    const root = path.join(repo, 'sub', 'ws');
    mkdirSync(root, { recursive: true });
    const { warnings } = ensureWorkspaceGuard(root);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/git work tree/);
  });

  it('writes nothing when the root itself contains .git', () => {
    const root = tmp();
    mkdirSync(path.join(root, '.git'));
    const { warnings } = ensureWorkspaceGuard(root);
    expect(warnings).toHaveLength(1);
    expect(existsSync(path.join(root, '.gitignore'))).toBe(false);
    expect(existsSync(path.join(root, 'private'))).toBe(false);
  });

  it.skipIf(ancestorHasGit(tmpdir()))('falls back to the resolved path for a nonexistent root', () => {
    const root = path.join(tmp(), 'does', 'not', 'exist');
    let result: { warnings: string[] } | undefined;
    expect(() => { result = ensureWorkspaceGuard(root); }).not.toThrow();
    expect(result!.warnings).toEqual([]);
    expect(readFileSync(path.join(root, '.gitignore'), 'utf8')).toBe('*\n');
  });

  it('never throws on an unusable path', () => {
    const base = tmp();
    const file = path.join(base, 'file.txt');
    writeFileSync(file, 'x');
    const bad = path.join(file, 'nested');
    let result: { warnings: string[] } | undefined;
    expect(() => { result = ensureWorkspaceGuard(bad); }).not.toThrow();
    expect(result!.warnings.length).toBeGreaterThan(0);
  });
});
