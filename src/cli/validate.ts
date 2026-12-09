import { existsSync } from 'node:fs';
import path from 'node:path';
import { loadManifests } from '../manifest/loader.js';
import type { Manifest } from '../manifest/schema.js';
import { makePathGuard } from '../security/acl.js';
import type { CliIo } from './init.js';

const SCRIPT = /\.(mjs|cjs|js)$/;

function extraIssues(m: Manifest, dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(path.join(dir, m.id, 'README.md'))) out.push('README.md: missing (rule 9)');
  const base = (m.command.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.exe$/, '');
  const entry = m.args[0];
  if (!m.external && base === 'node' && entry && SCRIPT.test(entry) && !entry.includes('{{')
    && !existsSync(path.resolve(m.cwd, entry))) {
    out.push(`args.0: script '${entry}' not found in cwd`);
  }
  return out;
}

/** `heyauto validate [id]`: corre o `loadManifests` (com a mesma guarda de ACL do serviço) mais as regras mecânicas; código 1 se houver problemas. */
export function runValidate(automationsDir: string, args: string[], io: CliIo, pathProblems: (paths: string[]) => Map<string, string> = makePathGuard()): number {
  if (args.length > 1 || args[0]?.startsWith('-')) { io.err('usage: heyauto validate [id]'); return 2; }
  const only = args[0];
  const { manifests, errors } = loadManifests(automationsDir, { pathProblems });
  const problems = new Map<string, string[]>();
  const add = (folder: string, issues: string[]) => problems.set(folder, [...(problems.get(folder) ?? []), ...issues]);
  for (const e of errors) add(e.folder, e.issues);
  for (const m of manifests) {
    const extra = extraIssues(m, automationsDir);
    if (extra.length) add(m.id, extra);
  }
  const known = new Set([...manifests.map((m) => m.id), ...errors.map((e) => e.folder)]);
  if (only !== undefined && !known.has(only)) { io.err(`${only}: no such automation in ${automationsDir}`); return 1; }

  let bad = 0;
  for (const folder of [...known].sort()) {
    if (only !== undefined && folder !== only) continue;
    const issues = problems.get(folder);
    if (!issues) { io.out(`ok   ${folder}`); continue; }
    bad++;
    for (const i of issues) io.err(`${folder}: ${i}`);
  }
  if (bad) { io.err(`${bad} automation(s) with problems`); return 1; }
  return 0;
}
