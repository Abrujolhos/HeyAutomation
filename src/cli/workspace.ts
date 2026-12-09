import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { CliIo } from './init.js';

/** Pasta `templates/automations` do repositório (funciona a partir de src/ e de dist/). */
export function defaultTemplatesDir(): string {
  return path.resolve(import.meta.dirname, '..', '..', 'templates', 'automations');
}

function seed(from: string, to: string, rel: string, io: CliIo): void {
  mkdirSync(to, { recursive: true });
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    const shown = path.posix.join(rel, e.name);
    if (e.isDirectory()) seed(src, dst, shown, io);
    else if (e.isFile()) {
      if (existsSync(dst)) io.out(`kept     ${shown}`);
      else { copyFileSync(src, dst); io.out(`created  ${shown}`); }
    }
  }
}

/**
 * `heyauto workspace init`: copia os modelos para a pasta das automações sem sobrescrever nada,
 * faz `git init` local (sem remoto) só se ainda não for um repositório, e garante um `.gitignore`.
 */
export function workspaceInit(dir: string, templatesDir: string, io: CliIo): number {
  if (!existsSync(templatesDir)) { io.err(`templates not found: ${templatesDir}`); return 1; }
  seed(templatesDir, dir, '', io);
  if (existsSync(path.join(dir, '.git'))) io.out('git      already a repository (kept, no remote added)');
  else {
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, stdio: 'pipe' });
      io.out('git      initialised a local repository (no remote)');
    } catch (e) {
      io.err(`git init failed: ${(e as Error).message}`);
      return 1;
    }
  }
  return 0;
}
