import type { MiddlewareHandler } from 'hono';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/db.js';
import type { Engine } from '../engine/engine.js';
import type { Services } from '../services/index.js';
import { ApiError } from './errors.js';
import { hasScope, type AuthInfo, type Scope } from './auth.js';

export interface ApiDeps {
  services: Services;
  engine: Engine;
  db: Db;
  config: AppConfig;
  /** Relógio injetável (testes). */
  now?: () => Date;
  /** Pasta da UI compilada (por omissão `dist/ui`). Testes passam uma pasta temporária. */
  uiDir?: string;
}

export type Env = { Variables: { auth: AuthInfo } };

/** Verifica o âmbito da rota. Corre antes da validação do pedido, por isso um 403 não revela nada do corpo. */
export function need(scope: Scope): MiddlewareHandler<Env> {
  return async (c, next) => {
    const auth = c.get('auth');
    if (!auth) throw new ApiError(401, 'unauthorized', 'Authentication required', { 'www-authenticate': 'Bearer' });
    if (!hasScope(auth.scopes, scope)) throw new ApiError(403, 'forbidden', `Missing scope: ${scope}`);
    await next();
  };
}

/** Parte comum da definição de uma rota protegida (âmbito + esquemas de segurança no OpenAPI). */
export function secured(scope: Scope) {
  return {
    middleware: [need(scope)] as MiddlewareHandler<Env>[],
    security: [{ bearerToken: [] }, { sessionCookie: [] }] as Record<string, string[]>[],
    'x-scope': scope,
  };
}

export const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const RUN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const TOKEN_ID_RE = /^[0-9a-f]{16}$/;

const HOST_RE = /^(?:127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/i;

/** Aceita só 127.0.0.1 e localhost (com ou sem porta), seja qual for a porta/interface onde se escuta (defesa contra DNS rebinding). */
export function hostAllowed(host: string | undefined): boolean {
  if (!host) return false;
  const m = HOST_RE.exec(host);
  if (!m) return false;
  return m[1] === undefined || Number(m[1]) <= 65535;
}

/** Mesma origem: o Origin tem de ser exatamente `http://<Host já validado>`. Origin em falta ou `null` falham. */
export function originAllowed(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || !host) return false;
  return origin.toLowerCase() === `http://${host.toLowerCase()}`;
}
