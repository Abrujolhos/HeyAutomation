import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Db } from './db/db.js';

function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** A cópia do dia só é refeita (por cima, de forma atómica) se tiver mais de 6 h, ou se `force` (serviço a parar). */
const DB_REFRESH_MS = 6 * 3_600_000;
const TMP_MAX_AGE_MS = 86_400_000;

/**
 * Cópia consistente da BD (VACUUM INTO) para `db-YYYYMMDD.sqlite`. Há um ficheiro por dia: escreve num temporário e
 * só então o põe no lugar (rename por cima), por isso nunca fica uma cópia a meio. Uma cópia do dia com menos de 6 h
 * mantém-se, salvo `force`.
 */
export function backupDb(db: Db, backupsDir: string, now: Date, opts: { force?: boolean } = {}): string {
  mkdirSync(backupsDir, { recursive: true });
  const final = path.join(backupsDir, `db-${ymd(now)}.sqlite`);
  if (existsSync(final) && !opts.force && now.getTime() - statSync(final).mtimeMs <= DB_REFRESH_MS) return final;
  const tmp = path.join(backupsDir, `.tmp-db-${process.pid}-${Date.now()}.sqlite`);
  try {
    db.prepare('VACUUM INTO ?').run(tmp); // caminho como parâmetro, sem interpolação
    renameSync(tmp, final);
  } finally {
    rmSync(tmp, { force: true });
  }
  return final;
}

const BACKUP_NAME = [/^db-\d{8}\.sqlite$/, /^automations-\d{8}$/];
const TMP_NAME = /^\.tmp-(db|automations)-/;

/**
 * Mantém as `keep` cópias mais recentes de cada tipo (por nome, que ordena por data) e apaga temporários
 * `.tmp-db-*` / `.tmp-automations-*` com mais de um dia (sobras de um crash). Ignora tudo o resto.
 */
export function pruneBackups(backupsDir: string, keep: number, now: Date = new Date()): number {
  if (!existsSync(backupsDir)) return 0;
  const names = readdirSync(backupsDir);
  let removed = 0;
  for (const n of names.filter((x) => TMP_NAME.test(x))) {
    const full = path.join(backupsDir, n);
    try {
      if (now.getTime() - statSync(full).mtimeMs > TMP_MAX_AGE_MS) { rmSync(full, { recursive: true, force: true }); removed++; }
    } catch {
      // desapareceu entretanto
    }
  }
  for (const re of BACKUP_NAME) {
    const mine = names.filter((n) => re.test(n)).sort().reverse();
    for (const n of mine.slice(Math.max(0, keep))) {
      rmSync(path.join(backupsDir, n), { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}

// ---------- .gitignore (subconjunto suficiente: *, ?, **, barra final = só pastas, barra inicial/meio = ancorado) ----------
interface Rule { re: RegExp; dirOnly: boolean; anchored: boolean }

/** Nunca vão para a cópia, mesmo que o .gitignore não os liste: segredos, registos e caches. */
const ALWAYS_IGNORED = ['.git/', 'node_modules/', '.env', '.env.*', '*.secret', 'secrets/', 'logs/', '__pycache__/', '.venv/', 'venv/'];

function compileRule(line: string): Rule | null {
  let p = line.trim();
  if (p === '' || p.startsWith('#') || p.startsWith('!')) return null;
  const dirOnly = p.endsWith('/');
  if (dirOnly) p = p.slice(0, -1);
  // `**/x` vale em qualquer profundidade, incluindo a própria pasta do .gitignore (o `.*` + `/` obrigatório falharia aí)
  const anyDepth = p.startsWith('**/');
  if (anyDepth) p = p.slice(3);
  const anchored = anyDepth || p.includes('/');
  if (p.startsWith('/')) p = p.slice(1);
  let src = anyDepth ? '(?:.*/)?' : '';
  for (let i = 0; i < p.length; i++) {
    const c = p.charAt(i);
    if (c === '*') {
      if (p.charAt(i + 1) === '*') { src += '.*'; i++; } else src += '[^/]*';
    } else if (c === '?') src += '[^/]';
    else src += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return { re: new RegExp(`^${src}$`), dirOnly, anchored };
}

function compileAll(lines: string[]): Rule[] {
  return lines.map(compileRule).filter((r): r is Rule => r !== null);
}

function ruleHits(rules: Rule[], relPosix: string, isDir: boolean): boolean {
  const base = relPosix.slice(relPosix.lastIndexOf('/') + 1);
  return rules.some((r) => (!r.dirOnly || isDir) && r.re.test(r.anchored ? relPosix : base));
}

/**
 * Copia a pasta das automações para `automations-YYYYMMDD` sem .git, node_modules, segredos (.env, *.secret),
 * registos nem caches, e sem o que os `.gitignore` (da raiz e das subpastas) listam. Cópia do dia nunca é substituída.
 */
export function backupAutomations(automationsDir: string, backupsDir: string, now: Date): string {
  mkdirSync(backupsDir, { recursive: true });
  const final = path.join(backupsDir, `automations-${ymd(now)}`);
  if (existsSync(final)) return final;
  const tmp = path.join(backupsDir, `.tmp-automations-${process.pid}-${Date.now()}`);
  const src = path.resolve(automationsDir);
  const skip = path.resolve(backupsDir);
  const always = compileAll(ALWAYS_IGNORED);
  const cache = new Map<string, Rule[]>();
  const rulesOf = (dir: string): Rule[] => {
    let r = cache.get(dir);
    if (!r) {
      try { r = compileAll(readFileSync(path.join(dir, '.gitignore'), 'utf8').split(/\r?\n/)); } catch { r = []; }
      cache.set(dir, r);
    }
    return r;
  };
  const ignored = (full: string): boolean => {
    const rel = path.relative(src, full).split(path.sep).join('/');
    if (rel === '') return false;
    let isDir = false;
    try { isDir = statSync(full).isDirectory(); } catch { /* ligação partida: trata-se como ficheiro */ }
    if (ruleHits(always, rel, isDir)) return true;
    // regras de cada .gitignore entre a raiz e a pasta do ficheiro, relativas à pasta onde esse .gitignore vive
    let dir = src;
    const parts = rel.split('/');
    for (let i = 0; i < parts.length; i++) {
      if (ruleHits(rulesOf(dir), parts.slice(i).join('/'), isDir)) return true;
      dir = path.join(dir, parts[i] as string);
    }
    return false;
  };
  try {
    cpSync(src, tmp, {
      recursive: true,
      filter: (s) => {
        if (path.resolve(s) === skip) return false; // se a pasta de cópias estiver dentro das automações, não se copia a si própria
        return !ignored(path.resolve(s));
      },
    });
    renameSync(tmp, final);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return final;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Apaga execuções terminadas há mais de `olderThanDays` (linhas, eventos, log e pasta da execução). Só toca em dataDir/logs e dataDir/runs. */
export function pruneRuns(db: Db, dataDir: string, olderThanDays: number, now: Date): number {
  const cutoff = new Date(now.getTime() - olderThanDays * 86_400_000).toISOString();
  const rows = db.prepare(
    `SELECT id, log_path FROM runs
     WHERE status NOT IN ('queued','running','waiting_approval') AND COALESCE(finished_at, queued_at) < ?`,
  ).all(cutoff) as { id: string; log_path: string | null }[];
  const root = path.resolve(dataDir);
  const logsRoot = path.join(root, 'logs');
  const runsRoot = path.join(root, 'runs');
  const del = db.prepare('DELETE FROM runs WHERE id = ?');
  for (const r of rows) {
    if (r.log_path) {
      const log = path.resolve(r.log_path);
      if (isInside(logsRoot, log)) rmSync(log, { force: true });
    }
    if (SAFE_ID.test(r.id)) {
      const dir = path.join(runsRoot, r.id);
      if (isInside(runsRoot, dir)) rmSync(dir, { recursive: true, force: true });
    }
    del.run(r.id);
  }
  return rows.length;
}
