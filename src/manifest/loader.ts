import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { ManifestError, parseManifest, type Manifest } from './schema.js';

export interface LoadError { folder: string; issues: string[] }

export interface LoadOptions {
  /**
   * Verificação de segurança dos caminhos reais (ACLs). Recebe os caminhos já resolvidos por `realpathSync.native`
   * (pasta da automação, `cwd`, comando absoluto) e devolve caminho -> motivo para os que falham.
   * Uma automação com algum caminho a falhar fica inválida (não é carregada), com o motivo.
   */
  pathProblems?: (paths: string[]) => Map<string, string>;
}

const ABS_ARG = /^(?:[A-Za-z]:[\\/]|\\\\)/;

function realOf(p: string): string {
  try { return realpathSync.native(p); } catch { return path.resolve(p); }
}

/** Formas de um argumento que podem conter um caminho: inteiro, `--opção=...`, `file:///D:/...`, `/in:D:\...` e `@D:\...`. */
export function argPathCandidates(a: string): string[] {
  const raw = [a];
  if (a.includes('=')) raw.push(a.slice(a.indexOf('=') + 1));
  const flag = /^\/[A-Za-z][\w-]*:(?=[A-Za-z]:[\\/]|\\\\)/.exec(a);
  if (flag) raw.push(a.slice(flag[0].length));
  if (a.startsWith('@')) raw.push(a.slice(1));
  const out: string[] = [];
  for (const c of raw) {
    out.push(c);
    if (/^file:\/\//i.test(c)) {
      try { out.push(fileURLToPath(c)); } catch { /* URL inválido: ignora */ }
    }
  }
  return out;
}

function guardPaths(m: Manifest, folderPath: string): { label: string; path: string }[] {
  const out = [{ label: 'folder', path: realOf(folderPath) }, { label: 'cwd', path: realOf(m.cwd) }];
  for (const [label, cmd] of [['command', m.command], ['selftest.command', m.selftest?.command]] as const) {
    if (cmd !== undefined && path.isAbsolute(cmd)) out.push({ label, path: realOf(cmd) });
  }
  // caminhos (absolutos ou relativos ao cwd) que existam nos `args`, em qualquer destas formas
  m.args.forEach((a, i) => {
    for (const cand of argPathCandidates(a)) {
      if (cand.includes('{{') || cand === '' || cand.startsWith('-')) continue;
      // absoluto: tal como está; relativo: resolvido contra o cwd (ex.: `node` + `run.mjs`, `../x/run.mjs`)
      const abs = ABS_ARG.test(cand) ? cand : path.resolve(m.cwd, cand);
      if (existsSync(abs)) { out.push({ label: `args.${i}`, path: realOf(abs) }); break; }
    }
  });
  return out;
}

export function loadManifests(dir: string, opts: LoadOptions = {}): { manifests: Manifest[]; errors: LoadError[] } {
  const r = loadAll(dir);
  const guard = opts.pathProblems;
  if (!guard || r.manifests.length === 0) return { manifests: r.manifests, errors: r.errors };
  const per = new Map(r.manifests.map((m) => [m.id, guardPaths(m, path.join(dir, r.folderOf.get(m.id) ?? m.id))] as const));
  const bad = guard([...new Set([...per.values()].flat().map((x) => x.path))]);
  const manifests: Manifest[] = [];
  for (const m of r.manifests) {
    const issues = (per.get(m.id) ?? []).filter((x) => bad.has(x.path)).map((x) => `acl: ${x.label} '${x.path}' is not safe: ${bad.get(x.path)}`);
    if (issues.length) r.errors.push({ folder: r.folderOf.get(m.id) ?? m.id, issues }); else manifests.push(m);
  }
  return { manifests, errors: r.errors };
}

function loadAll(dir: string): { manifests: Manifest[]; errors: LoadError[]; folderOf: Map<string, string> } {
  const folderOf = new Map<string, string>();
  const manifests: Manifest[] = [];
  const errors: LoadError[] = [];
  if (!existsSync(dir)) return { manifests, errors, folderOf };

  const folders: string[] = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (d.name.startsWith('_') || d.name.startsWith('.')) continue;
    if (d.isDirectory()) { folders.push(d.name); continue; }
    if (!d.isSymbolicLink()) continue;
    try {
      if (statSync(path.join(dir, d.name)).isDirectory()) folders.push(d.name);
    } catch (e) {
      errors.push({ folder: d.name, issues: [`link: cannot follow link (${(e as Error).message})`] });
    }
  }
  folders.sort();
  const seen = new Map<string, string>();

  for (const folder of folders) {
    const file = path.join(dir, folder, 'automation.yaml');
    const issues: string[] = [];
    let raw: unknown;
    try {
      raw = parseYaml(readFileSync(file, 'utf8'));
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      issues.push(code === 'ENOENT' ? 'automation.yaml: file not found' : `yaml: ${(e as Error).message}`);
    }
    if (issues.length === 0) {
      const id = typeof (raw as { id?: unknown } | null)?.id === 'string' ? (raw as { id: string }).id : undefined;
      const first = id !== undefined ? seen.get(id) : undefined;
      if (first !== undefined) issues.push(`id: duplicate id '${id}' (already used by folder '${first}')`);
      try {
        const m = parseManifest(raw, folder, dir);
        if (issues.length === 0) { manifests.push(m); seen.set(m.id, folder); folderOf.set(m.id, folder); }
      } catch (e) {
        if (!(e instanceof ManifestError)) throw e;
        issues.push(...e.issues);
      }
    }
    if (issues.length) errors.push({ folder, issues });
  }
  return { manifests, errors, folderOf };
}
