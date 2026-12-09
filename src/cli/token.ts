import type { Db } from '../db/db.js';
import { SCOPES, createToken, isScope, listTokens, revokeToken, type Scope } from '../api/auth.js';
import { TOKEN_NAME_RE } from '../api/schemas.js';
import type { CliIo } from './init.js';

const USAGE = 'usage: heyauto token create <name> [--scopes read,run] | token list | token revoke <id>';

/** `heyauto token create|list|revoke`. O segredo só é mostrado na criação. */
export async function runToken(db: Db, args: string[], io: CliIo, now: () => Date = () => new Date()): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === 'create') {
    const name = rest[0];
    if (!name || !TOKEN_NAME_RE.test(name)) { io.err(`token name must match ${TOKEN_NAME_RE}`); return 2; }
    let scopes: Scope[] = ['read'];
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] !== '--scopes') { io.err(`unknown argument: ${rest[i]}`); return 2; }
      const list = (rest[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const bad = list.filter((s) => !isScope(s));
      if (list.length === 0 || bad.length > 0) { io.err(`invalid scopes${bad.length ? ` (${bad.join(', ')})` : ''}; valid: ${SCOPES.join(', ')}`); return 2; }
      scopes = list as Scope[];
    }
    const t = await createToken(db, name, scopes, now());
    db.prepare('INSERT INTO audit_log (ts, actor, action, target, detail) VALUES (?,?,?,?,?)')
      .run(now().toISOString(), 'cli', 'token.create', t.id, JSON.stringify({ name: t.name, scopes: t.scopes }));
    io.out(`Token '${t.name}' (id ${t.id}, scopes: ${t.scopes.join(',')}). Copy it now: it is not shown again.`);
    io.out(t.token);
    return 0;
  }
  if (sub === 'list') {
    const all = listTokens(db);
    if (all.length === 0) io.out('(no tokens)');
    for (const t of all) {
      io.out([t.id, t.name, t.scopes.join(','), `created ${t.createdAt}`, t.lastUsedAt ? `used ${t.lastUsedAt}` : 'never used', t.revokedAt ? `REVOKED ${t.revokedAt}` : 'active'].join('  '));
    }
    return 0;
  }
  if (sub === 'revoke') {
    const id = rest[0];
    if (!id || !/^[0-9a-f]{16}$/.test(id)) { io.err('token id must be 16 hex characters (see `heyauto token list`)'); return 2; }
    if (!revokeToken(db, id, now())) { io.err('no active token with that id'); return 1; }
    db.prepare('INSERT INTO audit_log (ts, actor, action, target) VALUES (?,?,?,?)').run(now().toISOString(), 'cli', 'token.revoke', id);
    io.out(`Token ${id} revoked.`);
    return 0;
  }
  io.err(USAGE);
  return 2;
}
