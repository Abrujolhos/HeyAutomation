import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/db.js';

export const SESSION_COOKIE = 'heyauto_session';
export const SCOPES = ['read', 'run', 'config', 'approve', 'admin'] as const;
export type Scope = (typeof SCOPES)[number];
const SCOPE_SET: ReadonlySet<string> = new Set(SCOPES);
export const isScope = (s: string): s is Scope => SCOPE_SET.has(s);

export interface AuthInfo {
  kind: 'token' | 'session';
  /** Quem aparece na auditoria: `token:<nome>` ou `ui`. */
  actor: string;
  scopes: ReadonlySet<Scope>;
}

/** `admin` inclui todos os outros âmbitos (quem gere tokens podia criar um token com qualquer âmbito). */
export function hasScope(scopes: ReadonlySet<Scope>, need: Scope): boolean {
  return scopes.has(need) || scopes.has('admin');
}

const sha256 = (s: string): Buffer => createHash('sha256').update(s).digest();
const sha256hex = (s: string): string => sha256(s).toString('hex');

// ---------------------------------------------------------------- palavras-passe (scrypt)

const SCRYPT = { N: 1 << 17, r: 8, p: 1, keylen: 64 } as const;
const maxmemFor = (N: number, r: number): number => 128 * N * r * 2 + 1024 * 1024;

function scryptAsync(password: string, salt: Buffer, N: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, keylen, { N, r, p, maxmem: maxmemFor(N, r) }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** Formato: `scrypt$N$r$p$<salt b64url>$<hash b64url>`; sal aleatório de 16 bytes por utilizador. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]); const r = Number(parts[2]); const p = Number(parts[3]);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  if (N < 2 || N > 1 << 20 || (N & (N - 1)) !== 0 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  const salt = Buffer.from(parts[4] ?? '', 'base64url');
  const expected = Buffer.from(parts[5] ?? '', 'base64url');
  if (salt.length < 8 || expected.length < 16 || expected.length > 128) return false;
  try {
    const key = await scryptAsync(password, salt, N, r, p, expected.length);
    return timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;
/** Hash descartável: gasta o mesmo tempo quando o utilizador não existe (sem enumeração por tempo). */
const getDummyHash = (): Promise<string> => (dummyHash ??= hashPassword(randomBytes(16).toString('hex')));

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;

/** Cria o utilizador, ou troca a palavra-passe se já existir (e termina todas as sessões). */
export async function createUser(db: Db, id: string, password: string): Promise<void> {
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`password must have at least ${MIN_PASSWORD_LENGTH} characters`);
  if (password.length > MAX_PASSWORD_LENGTH) throw new Error(`password must have at most ${MAX_PASSWORD_LENGTH} characters`);
  const hash = await hashPassword(password);
  db.prepare('INSERT INTO users (id, password_hash) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash').run(id, hash);
  db.prepare('DELETE FROM sessions').run();
}

export const userExists = (db: Db, id: string): boolean => db.prepare('SELECT 1 AS x FROM users WHERE id = ?').get(id) !== undefined;

export async function checkPassword(db: Db, userId: string, password: string): Promise<boolean> {
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string } | undefined;
  if (!row) {
    await verifyPassword(password, await getDummyHash());
    return false;
  }
  return verifyPassword(password, row.password_hash);
}

// ---------------------------------------------------------------- limite de tentativas de login

export interface LoginLimiter {
  /** Segundos a esperar se estiver bloqueado, senão 0. */
  blockedFor(now: Date): number;
  fail(now: Date): void;
  success(): void;
}

/** 5 falhas seguidas bloqueiam 30 s; cada falha seguinte duplica (máx. 15 min). Um só contador: é uma app de um utilizador. */
export function createLoginLimiter(free = 5, baseMs = 30_000, maxMs = 900_000, decayMs = 3_600_000): LoginLimiter {
  let failures = 0;
  let lockedUntil = 0;
  let lastFailAt = 0;
  return {
    blockedFor(now) {
      return Math.max(0, Math.ceil((lockedUntil - now.getTime()) / 1000));
    },
    fail(now) {
      // 1 h sem falhas: o contador recomeça (falhas antigas não somam para sempre)
      if (failures > 0 && now.getTime() - lastFailAt >= decayMs) failures = 0;
      lastFailAt = now.getTime();
      failures += 1;
      if (failures >= free) lockedUntil = now.getTime() + Math.min(maxMs, baseMs * 2 ** (failures - free));
    },
    success() {
      failures = 0;
      lockedUntil = 0;
    },
  };
}

// ---------------------------------------------------------------- sessões

const DEFAULT_SESSION_HOURS = 12;

/** Session lifetime: HEYAUTO_SESSION_HOURS (1 to 8760, whole hours), default 12. Longer = stay signed in on this PC. */
export function sessionTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.HEYAUTO_SESSION_HOURS;
  const h = raw && /^\d{1,4}$/.test(raw) ? Number(raw) : DEFAULT_SESSION_HOURS;
  return (h >= 1 && h <= 8760 ? h : DEFAULT_SESSION_HOURS) * 3_600_000;
}

export const SESSION_TTL_MS = sessionTtlMs();

/** O id devolvido ao browser nunca é guardado: só o seu sha256. */
export function createSession(db: Db, now: Date): { id: string; expiresAt: Date } {
  const id = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + sessionTtlMs());
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now.toISOString());
  db.prepare('INSERT INTO sessions (id, expires_at) VALUES (?, ?)').run(sha256hex(id), expiresAt.toISOString());
  return { id, expiresAt };
}

export function validSession(db: Db, id: string, now: Date): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(id)) return false;
  const key = sha256hex(id);
  const row = db.prepare('SELECT expires_at FROM sessions WHERE id = ?').get(key) as { expires_at: string } | undefined;
  if (!row) return false;
  if (Date.parse(row.expires_at) <= now.getTime()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(key);
    return false;
  }
  return true;
}

export function deleteSession(db: Db, id: string): void {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sha256hex(id));
}

// ---------------------------------------------------------------- tokens de API

export interface TokenInfo {
  id: string; name: string; scopes: Scope[]; createdAt: string; lastUsedAt: string | null; revokedAt: string | null;
}
interface TokenRow { id: string; name: string; hash: string; scopes: string; created_at: string; last_used_at: string | null; revoked_at: string | null }

const TOKEN_RE = /^hat_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;
const toScopes = (s: string): Scope[] => s.split(',').filter(isScope);
const toInfo = (r: TokenRow): TokenInfo => ({
  id: r.id, name: r.name, scopes: toScopes(r.scopes), createdAt: r.created_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at,
});

/** Formato `hat_<id>_<segredo>`; o segredo só existe no valor devolvido aqui, na BD fica o sha256 do token inteiro. */
export async function createToken(db: Db, name: string, scopes: readonly Scope[], now: Date): Promise<TokenInfo & { token: string }> {
  const uniq = [...new Set(scopes)];
  if (uniq.length === 0) throw new Error('a token needs at least one scope');
  const id = randomBytes(8).toString('hex');
  const token = `hat_${id}_${randomBytes(32).toString('base64url')}`;
  db.prepare('INSERT INTO tokens (id, name, hash, scopes, created_at) VALUES (?,?,?,?,?)')
    .run(id, name, sha256hex(token), uniq.join(','), now.toISOString());
  return { ...toInfo(db.prepare('SELECT * FROM tokens WHERE id = ?').get(id) as unknown as TokenRow), token };
}

export function listTokens(db: Db): TokenInfo[] {
  return (db.prepare('SELECT * FROM tokens ORDER BY created_at, id').all() as unknown as TokenRow[]).map(toInfo);
}

export function revokeToken(db: Db, id: string, now: Date): boolean {
  const r = db.prepare('UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now.toISOString(), id);
  return Number(r.changes) > 0;
}

/** Procura pelo id embutido e compara os hashes em tempo constante. */
export function verifyToken(db: Db, token: string, now: Date): AuthInfo | undefined {
  const m = TOKEN_RE.exec(token);
  if (!m) return undefined;
  const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(m[1] as string) as TokenRow | undefined;
  const expected = Buffer.from(row?.hash ?? '0'.repeat(64), 'hex');
  const ok = timingSafeEqual(sha256(token), expected.length === 32 ? expected : Buffer.alloc(32));
  if (!row || !ok || row.revoked_at) return undefined;
  const last = row.last_used_at ? Date.parse(row.last_used_at) : 0;
  if (now.getTime() - last > 60_000) db.prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?').run(now.toISOString(), row.id);
  return { kind: 'token', actor: `token:${row.name}#${row.id}`, scopes: new Set(toScopes(row.scopes)) };
}
