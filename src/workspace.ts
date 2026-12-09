import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Keeps user data apart from any git repository: creates <root>/private and seeds a catch-all
 * .gitignore at the workspace root (never overwritten), unless the root is inside a git work
 * tree: then it only warns and writes nothing. Never throws; problems are returned as warnings.
 */
export function ensureWorkspaceGuard(root: string): { warnings: string[] } {
  const warnings: string[] = [];
  let real = path.resolve(root);
  try { real = realpathSync(real); } catch { /* not created yet: keep the resolved path */ }

  try {
    for (let dir = real; ; dir = path.dirname(dir)) {
      if (existsSync(path.join(dir, '.git'))) {
        warnings.push(`workspace guard: ${real} is inside a git work tree (${dir}). Keep your data outside any repository, or set HEYAUTO_HOME to another folder. Nothing was written there.`);
        return { warnings };
      }
      if (path.dirname(dir) === dir) break;
    }
  } catch (e) {
    warnings.push(`workspace guard: git check failed: ${(e as Error).message}`);
    return { warnings };
  }

  try {
    mkdirSync(path.join(real, 'private'), { recursive: true });
  } catch (e) {
    warnings.push(`workspace guard: cannot create ${path.join(real, 'private')}: ${(e as Error).message}`);
  }

  try {
    const ignore = path.join(real, '.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, '*\n', { flag: 'wx' });
  } catch (e) {
    warnings.push(`workspace guard: cannot write .gitignore in ${real}: ${(e as Error).message}`);
  }
  return { warnings };
}
