import { OpenAPIHono } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { getCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import type { MiddlewareHandler } from 'hono';
import { ConfigValidationError, VersionConflictError } from '../services/index.js';
import { SESSION_COOKIE, createLoginLimiter, validSession, verifyToken, type AuthInfo, SCOPES } from './auth.js';
import { ApiError, STATUS_MESSAGES, errorBody } from './errors.js';
import { hostAllowed, originAllowed, type ApiDeps, type Env } from './context.js';
import { createMcpHandler } from '../mcp/server.js';
import { automationRoutes } from './routes/automations.js';
import { runRoutes } from './routes/runs.js';
import { secretRoutes } from './routes/secrets.js';
import { systemRoutes } from './routes/system.js';
import { tokenRoutes } from './routes/tokens.js';
import { defaultUiDir, uiRoutes } from './ui.js';

export type { ApiDeps } from './context.js';

export const MAX_BODY_BYTES = 64 * 1024;
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const PUBLIC = new Set(['GET /api/health', 'POST /api/login']);

export function createApp(deps: ApiDeps): OpenAPIHono<Env> {
  const now = deps.now ?? (() => new Date());
  const app = new OpenAPIHono<Env>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const issues = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
        return c.json(errorBody('bad_request', 'Invalid request', issues), 400);
      }
      return undefined;
    },
  });

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerToken', {
    type: 'http', scheme: 'bearer', description: `API token \`hat_...\`. Scopes: ${SCOPES.join(', ')}.`,
  });
  app.openAPIRegistry.registerComponent('securitySchemes', 'sessionCookie', {
    type: 'apiKey', in: 'cookie', name: SESSION_COOKIE, description: 'Session from POST /api/login (HttpOnly, SameSite=Strict). Unsafe methods also need a same-origin Origin header.',
  });

  // 1. cabeçalhos de endurecimento (sem CORS: nunca se enviam cabeçalhos Access-Control-*)
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    if (c.req.path.startsWith('/api/')) c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    await next();
  });

  // 2. Host
  app.use('*', async (c, next) => {
    if (!hostAllowed(c.req.header('host'))) throw new ApiError(403, 'forbidden', 'Forbidden host');
    await next();
  });

  // 3. tamanho do corpo
  app.use('/api/*', bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json(errorBody('payload_too_large', 'Request body too large'), 413),
  }));

  // 4. só JSON nos pedidos com corpo
  app.use('/api/*', async (c, next) => {
    if (UNSAFE.has(c.req.method)) {
      const type = c.req.header('content-type');
      const len = c.req.header('content-length');
      if (type && len !== '0' && !/^application\/json\s*(;|$)/i.test(type)) {
        throw new ApiError(415, 'unsupported_media_type', 'Content-Type must be application/json');
      }
    }
    await next();
  });

  // 5. autenticação (negar por defeito: só health e login ficam abertos)
  const authenticate: MiddlewareHandler<Env> = async (c, next) => {
    if (PUBLIC.has(`${c.req.method} ${c.req.path}`)) return next();
    const challenge = { 'www-authenticate': 'Bearer' };
    const header = c.req.header('authorization');
    let auth: AuthInfo | undefined;
    if (header !== undefined) {
      const m = /^Bearer ([^\s]+)$/i.exec(header);
      auth = m ? verifyToken(deps.db, m[1] as string, now()) : undefined;
      if (!auth) throw new ApiError(401, 'unauthorized', 'Invalid credentials', challenge);
    } else {
      const sid = getCookie(c, SESSION_COOKIE);
      if (!sid || !validSession(deps.db, sid, now())) throw new ApiError(401, 'unauthorized', 'Authentication required', challenge);
      // pedidos que alteram estado e vêm por cookie: só da mesma origem
      if (UNSAFE.has(c.req.method) && !originAllowed(c.req.header('origin'), c.req.header('host'))) {
        throw new ApiError(403, 'forbidden', 'Cross-origin request refused');
      }
      auth = { kind: 'session', actor: 'ui', scopes: new Set(SCOPES) };
    }
    c.set('auth', auth);
    await next();
  };
  app.use('/api/*', authenticate);

  // MCP: só Bearer (sem cookie, por isso sem superfície CSRF), mesmo Host check, sem sessões
  const mcp = createMcpHandler({ services: deps.services, engine: deps.engine });
  app.use('/mcp', bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json(errorBody('payload_too_large', 'Request body too large'), 413),
  }));
  app.post('/mcp', async (c) => {
    // o Claude Code não envia Origin; se vier (browser), só aceita a mesma origem
    const origin = c.req.header('origin');
    if (origin !== undefined && !originAllowed(origin, c.req.header('host'))) throw new ApiError(403, 'forbidden', 'Cross-origin request refused');
    const m = /^Bearer ([^\s]+)$/i.exec(c.req.header('authorization') ?? '');
    const auth = m ? verifyToken(deps.db, m[1] as string, now()) : undefined;
    if (!auth) throw new ApiError(401, 'unauthorized', 'Invalid credentials', { 'www-authenticate': 'Bearer' });
    return mcp(c.req.raw, auth);
  });
  app.all('/mcp', (c) => c.json(errorBody('method_not_allowed', 'Use POST'), 405, { allow: 'POST' }));

  const limiter = createLoginLimiter();
  systemRoutes(app, deps, limiter);
  automationRoutes(app, deps);
  runRoutes(app, deps);
  tokenRoutes(app, deps);
  secretRoutes(app, deps);

  // UI (SPA): depois da API e do MCP; o Host check (passo 2) já corre para estes pedidos
  uiRoutes(app, deps.uiDir ?? defaultUiDir());

  app.notFound((c) => c.json(errorBody('not_found', 'Not found'), 404));
  app.onError((err, c) => {
    if (err instanceof ApiError) {
      for (const [k, v] of Object.entries(err.headers)) c.header(k, v);
      return c.json(errorBody(err.code, err.message, err.details), err.status);
    }
    if (err instanceof VersionConflictError) return c.json(errorBody('version_conflict', 'Config changed since you loaded it; reload and retry', { expected: err.expected, current: err.actual }), 409);
    if (err instanceof ConfigValidationError) return c.json(errorBody('invalid_config', 'Config does not match the schema', err.issues), 422);
    if (err instanceof HTTPException) {
      const status = [400, 401, 403, 404, 405, 409, 413, 415, 422, 429].includes(err.status) ? err.status : 400;
      const [code, message] = STATUS_MESSAGES[status] as [string, string];
      return c.json(errorBody(code, message), status as 400);
    }
    // detalhe só no stderr do serviço, nunca no corpo da resposta
    console.error(`[api] ${c.req.method} ${c.req.path}: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    const [code, message] = STATUS_MESSAGES[500] as [string, string];
    return c.json(errorBody(code, message), 500);
  });

  return app;
}

export function buildOpenApiDocument(app: OpenAPIHono<Env>, port = 4747): object {
  return app.getOpenAPI31Document({
    openapi: '3.1.0',
    info: { title: 'HeyAutomation API', version: '0.1.0', description: 'Local REST API. Listens on 127.0.0.1 only; Host must be 127.0.0.1 or localhost.' },
    servers: [{ url: `http://127.0.0.1:${port}` }],
  });
}
