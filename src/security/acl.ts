import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { psEnv, POWERSHELL_PATH } from './psenv.js';

export const ALLOW_INSECURE_ENV = 'HEYAUTO_ALLOW_INSECURE_ACL';

/** SIDs que podem escrever nas pastas do serviço: SYSTEM, Administrators, CREATOR OWNER (+ o utilizador atual). */
export const SYSTEM_SID = 'S-1-5-18';
export const ADMINS_SID = 'S-1-5-32-544';
const CREATOR_OWNER_SID = 'S-1-3-0';
const TRUSTED_INSTALLER_PREFIX = 'S-1-5-80-';

// FileSystemRights que permitem alterar: WriteData, AppendData, WriteExtendedAttributes, DeleteSubdirectoriesAndFiles,
// WriteAttributes, Delete, ChangePermissions, TakeOwnership, GenericAll, GenericWrite.
const WRITE_MASK = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000;

/** `error` preenchido: o caminho não pôde ser lido (unidade em falta, USB desligada...); conta como problema desse caminho. */
export interface AclEntry { path: string; sid: string; identity: string; rights: number; error?: string }
export interface AclRead { user: string; entries: AclEntry[]; errors?: { path: string; message: string }[] }
export type AclReader = (paths: string[]) => AclRead

/**
 * Direitos que permitem substituir, apagar ou renomear um filho de uma pasta (ou mudar quem manda nela): DeleteSubdirectoriesAndFiles,
 * Delete, ChangePermissions, TakeOwnership, GenericAll, GenericWrite. Usada nos antecessores: só criar ficheiros ou subpastas
 * (WriteData/AppendData, ex.: "Authenticated Users" na raiz de C:) não deixa trocar um filho que já existe.
 */
export const TAMPER_MASK = 0x40 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000;

/** Entradas "Allow" que dão escrita a quem não é o utilizador atual, SYSTEM nem Administrators. */
export function insecureEntries(entries: AclEntry[], currentUserSid: string, mask: number = WRITE_MASK): AclEntry[] {
  const ok = new Set([SYSTEM_SID, ADMINS_SID, CREATOR_OWNER_SID, currentUserSid]);
  return entries.filter((e) => !ok.has(e.sid) && !e.sid.startsWith(TRUSTED_INSTALLER_PREFIX) && (e.rights & mask) !== 0);
}

// Caminhos entram e saem como base64 de JSON UTF-8: nem argumentos de linha de comando nem o stdout na codepage OEM
// (que estragam "ação", "Relatórios"...) tocam nos nomes. O resultado usa o índice do pedido, não o texto devolvido.
const READ_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:HEYAUTO_ACL_PATHS_B64))
$paths = @()
foreach ($x in (ConvertFrom-Json $json)) { $paths += [string]$x }
$out = @()
$errs = @()
for ($i = 0; $i -lt $paths.Count; $i++) {
  $p = [string]$paths[$i]
  try {
    $acl = Get-Acl -LiteralPath $p
    foreach ($r in $acl.Access) {
      if ($r.AccessControlType -ne 'Allow') { continue }
      try { $sid = $r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $sid = [string]$r.IdentityReference }
      $out += [pscustomobject]@{ i = $i; sid = $sid; identity = [string]$r.IdentityReference; rights = [int]$r.FileSystemRights }
    }
  } catch {
    $errs += [pscustomobject]@{ i = $i; message = [string]$_.Exception.Message }
  }
}
$res = @{ user = $me; entries = $out; errors = $errs } | ConvertTo-Json -Compress -Depth 4
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($res))
`;

/**
 * Pasta real (sem junctions nem links) da pasta existente mais próxima: `Get-Acl` numa junction lê a ACL da própria
 * junction, não a da pasta de destino, por isso a verificação tem de olhar para o caminho real.
 */
export function nearestRealPath(p: string): string {
  let t = path.resolve(p);
  while (!existsSync(t) && path.dirname(t) !== t) t = path.dirname(t);
  try { return realpathSync.native(t); } catch { return t; }
}

/**
 * Lê as ACLs com `Get-Acl` (PowerShell). Para pastas que ainda não existem usa a pasta existente mais próxima; resolve links.
 * Fecha por defeito: cada caminho pedido tem de devolver entradas ou um erro; se não devolver nenhum dos dois conta como
 * "ACL unreadable" (nunca como seguro). O resultado liga-se ao pedido por índice, não pelo texto que o PowerShell devolve.
 */
export function readAcls(paths: string[]): AclRead & { errors: { path: string; message: string }[] } {
  const existing = [...new Set(paths.map(nearestRealPath))];
  const b64 = Buffer.from(JSON.stringify(existing), 'utf8').toString('base64');
  const r = spawnSync(POWERSHELL_PATH, ['-NoProfile', '-NonInteractive', '-Command', READ_SCRIPT], {
    encoding: 'utf8', windowsHide: true, shell: false, timeout: 30_000,
    env: psEnv(process.env, { HEYAUTO_ACL_PATHS_B64: b64 }), // sem PSModulePath: ver psenv.ts
  });
  if (r.status !== 0) throw new Error(`could not read ACLs: ${(r.stderr || r.error?.message || 'powershell failed').trim()}`);
  const parsed = JSON.parse(Buffer.from(r.stdout.trim(), 'base64').toString('utf8')) as {
    user: string;
    entries: { i: number; sid: string; identity: string; rights: number } | { i: number; sid: string; identity: string; rights: number }[] | null;
    errors: { i: number; message: string } | { i: number; message: string }[] | null;
  };
  const list = <T,>(v: T | T[] | null | undefined): T[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);
  const entries: AclEntry[] = [];
  const errors: { path: string; message: string }[] = [];
  const seen = new Set<number>();
  for (const e of list(parsed.entries)) {
    const p = existing[e.i];
    if (p === undefined) continue;
    seen.add(e.i);
    entries.push({ path: p, sid: e.sid, identity: e.identity, rights: e.rights });
  }
  for (const e of list(parsed.errors)) {
    const p = existing[e.i];
    if (p === undefined) continue;
    seen.add(e.i);
    errors.push({ path: p, message: e.message });
  }
  existing.forEach((p, i) => { if (!seen.has(i)) errors.push({ path: p, message: 'ACL unreadable (no entries returned)' }); });
  return { user: parsed.user, entries, errors };
}

export interface AclGate {
  /** false: o serviço (ou a instalação) tem de recusar. */
  allow: boolean;
  /** Linhas para o registo/consola. */
  messages: string[];
  problems: AclEntry[];
}

/**
 * Decide se se pode arrancar. Só Windows (nas outras plataformas não há ACLs de NTFS e devolve allow).
 * `HEYAUTO_ALLOW_INSECURE_ACL=1` deixa passar com um aviso bem visível (testes, pastas temporárias).
 */
export function checkAcl(
  paths: string[],
  env: NodeJS.ProcessEnv = process.env,
  read: AclReader = readAcls,
  platform: NodeJS.Platform = process.platform,
): AclGate {
  if (platform !== 'win32') return { allow: true, messages: [], problems: [] };
  const res = read([...new Set(paths.map(nearestRealPath))]);
  const problems = [...insecureEntries(res.entries, res.user), ...(res.errors ?? []).map(unreadableEntry)];
  if (problems.length === 0) return { allow: true, messages: [], problems };
  const lines = problems.map((p) => `  ${p.path}: ${describeProblem(p)}`);
  if (env[ALLOW_INSECURE_ENV] === '1') {
    return {
      allow: true, problems,
      messages: [`WARNING *** INSECURE ACL ALLOWED BY ${ALLOW_INSECURE_ENV}=1: other principals can modify the service folders (they could run code as you). ***`, ...lines],
    };
  }
  return {
    allow: false, problems,
    messages: [
      'refused to start: other principals can write to the HeyAutomation folders (they could change automations and run code as you):',
      ...lines,
      'Fix: run scripts\\harden-acl.ps1 (prints the icacls commands; add -Apply to run them). Override only for tests: ' + `${ALLOW_INSECURE_ENV}=1.`,
    ],
  };
}

/** SID do utilizador atual (via `whoami /user`), ou null se não for possível. */
export function currentUserSid(): string | null {
  if (process.platform !== 'win32') return null;
  const whoami = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'whoami.exe');
  const r = spawnSync(whoami, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true, shell: false, timeout: 15_000 });
  if (r.status !== 0) return null;
  return /"(S-1-[0-9-]+)"\s*$/.exec(r.stdout.trim())?.[1] ?? null;
}

/** Argumentos do icacls que deixam só SYSTEM, Administrators e o utilizador com controlo total. */
export function icaclsArgs(root: string, userSid: string): string[] {
  const grants = [`*${SYSTEM_SID}`, `*${ADMINS_SID}`, userSid.startsWith('S-') ? `*${userSid}` : userSid].map((s) => `${s}:(OI)(CI)F`);
  return [root, '/inheritance:r', '/grant:r', ...grants];
}

/** Linha de comando igual em PowerShell e cmd: tudo entre aspas (`(OI)`, `*` e `:` não são interpretados). */
export function icaclsCommand(root: string, userSid: string): string {
  return ['icacls', ...icaclsArgs(root, userSid).map((a) => `"${a}"`)].join(' ');
}

function unreadableEntry(e: { path: string; message: string }): AclEntry {
  return { path: e.path, sid: '?', identity: 'unreadable', rights: 0, error: e.message };
}

/** Texto curto de um problema: "unreadable: ..." ou "<quem> (<sid>) can write". */
export function describeProblem(e: AclEntry): string {
  return e.error !== undefined ? `ACL could not be read: ${e.error}` : `${e.identity} (${e.sid}) can write`;
}

interface CacheRec { user: string; entries: AclEntry[]; error?: string }

/**
 * Cache só da leitura da ACL (o `realpath` resolve-se sempre, por isso uma junction que mude de destino é relida).
 * Chave: caminho real; o mtime da pasta/ficheiro fica dentro da entrada e uma mudança substitui-a (sem chaves antigas
 * acumuladas). Máximo de entradas (por omissão 500; apaga as mais antigas). TTL por omissão 5 min (cada recarga de 15 s
 * lançaria o PowerShell, ~0,4 s). Limite aceite: um veredicto "seguro" pode durar até 5 min depois de a ACL ser enfraquecida
 * (mudar só a ACL de uma pasta pode nem alterar o mtime).
 */
export class AclCache {
  private readonly map = new Map<string, { at: number; mtime: number; rec: CacheRec }>();
  constructor(private readonly ttlMs = 5 * 60_000, private readonly now: () => number = Date.now, private readonly maxEntries = 500) {}
  get size(): number { return this.map.size; }
  private static mtime(real: string): number | null {
    try { return statSync(real).mtimeMs; } catch { return null; }
  }
  get(real: string): CacheRec | undefined {
    const m = AclCache.mtime(real);
    const hit = this.map.get(real);
    if (!hit || m === null) return undefined;
    if (hit.mtime !== m || this.now() - hit.at > this.ttlMs) { this.map.delete(real); return undefined; }
    return hit.rec;
  }
  set(real: string, rec: CacheRec): void {
    const m = AclCache.mtime(real);
    if (m === null) return;
    this.map.delete(real); // reinserir no fim: a ordem do Map é a idade
    this.map.set(real, { at: this.now(), mtime: m, rec });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
}

/**
 * Problemas por caminho de entrada (a chave é o caminho tal como foi dado, p. ex. a pasta da automação ou o `cwd`).
 * Vazio em não-Windows ou com HEYAUTO_ALLOW_INSECURE_ACL=1 (o aviso já saiu no arranque pelo `checkAcl`).
 * Nunca lança: um caminho ilegível (unidade inexistente, USB desligada) ou uma leitura falhada tornam-se problema
 * desse(s) caminho(s) (a automação fica inválida), nunca uma exceção que bloqueie o arranque ou a recarga.
 */
export function aclProblems(
  paths: string[],
  env: NodeJS.ProcessEnv = process.env,
  read: AclReader = readAcls,
  platform: NodeJS.Platform = process.platform,
  cache: AclCache | null = null,
  mask: number = WRITE_MASK,
): Map<string, AclEntry[]> {
  const out = new Map<string, AclEntry[]>();
  if (platform !== 'win32' || env[ALLOW_INSECURE_ENV] === '1' || paths.length === 0) return out;
  const real = new Map<string, string>();
  for (const p of paths) {
    try { real.set(p, nearestRealPath(p)); } catch (e) { out.set(p, [unreadableEntry({ path: p, message: (e as Error).message })]); }
  }
  const recs = new Map<string, CacheRec>();
  const todo: string[] = [];
  for (const r of new Set(real.values())) {
    const hit = cache?.get(r);
    if (hit) recs.set(r, hit); else todo.push(r);
  }
  if (todo.length) {
    try {
      const res = read(todo);
      const errs = new Map((res.errors ?? []).map((e) => [e.path, e.message] as const));
      for (const r of todo) {
        const rec: CacheRec = { user: res.user, entries: res.entries.filter((x) => x.path === r), error: errs.get(r) };
        recs.set(r, rec);
        cache?.set(r, rec);
      }
    } catch (e) {
      // leitura falhada (PowerShell indisponível...): fecha por defeito, mas só estas automações; não é guardada em cache
      for (const r of todo) recs.set(r, { user: '', entries: [], error: (e as Error).message });
    }
  }
  for (const [input, r] of real) {
    const rec = recs.get(r);
    if (!rec) continue;
    const mine = rec.error !== undefined ? [unreadableEntry({ path: r, message: rec.error })] : insecureEntries(rec.entries, rec.user, mask);
    if (mine.length) out.set(input, mine);
  }
  return out;
}

/** Guarda de caminhos para o `loadManifests` (serviço e `heyauto validate` usam a mesma): caminho real -> motivo. */
export function makePathGuard(
  cache: AclCache | null = new AclCache(),
  env: NodeJS.ProcessEnv = process.env,
  read: AclReader = readAcls,
  platform: NodeJS.Platform = process.platform,
  mask: number = WRITE_MASK,
): (paths: string[]) => Map<string, string> {
  return (paths) => new Map([...aclProblems(paths, env, read, platform, cache, mask)].map(([p, es]) => [p, es.map(describeProblem).join('; ')]));
}
