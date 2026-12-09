import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { SCOPES, SESSION_COOKIE, checkPassword, createSession, deleteSession, MAX_PASSWORD_LENGTH, type LoginLimiter } from '../auth.js';
import { originAllowed, secured, type ApiDeps, type Env } from '../context.js';
import { ApiError, ErrorSchema } from '../errors.js';
import { AuditEntrySchema, DashboardSchema, OkSchema, QueueItemSchema, ScopeSchema, SettingsSchema } from '../schemas.js';

const json = <T extends z.ZodType>(schema: T, description: string) => ({ content: { 'application/json': { schema } }, description });
const err = (description: string) => json(ErrorSchema, description);

/** Serializa os logins: sem isto, tentativas em paralelo passavam todas antes de o bloqueio entrar em vigor. */
function serial() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };
}

export function systemRoutes(app: OpenAPIHono<Env>, d: ApiDeps, limiter: LoginLimiter): void {
  const now = d.now ?? (() => new Date());
  const exclusive = serial();

  app.openapi(createRoute({
    method: 'get', path: '/api/health', tags: ['system'], summary: 'Liveness probe (no auth)',
    responses: { 200: json(z.object({ ok: z.literal(true) }), 'Service is up') },
  }), (c) => c.json({ ok: true as const }, 200));

  app.openapi(createRoute({
    method: 'post', path: '/api/login', tags: ['auth'], summary: 'Log in with the local password; sets the session cookie',
    request: { body: { required: true, content: { 'application/json': { schema: z.object({
      password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
      user: z.string().min(1).max(64).regex(/^[A-Za-z0-9_.-]+$/).default('admin'),
    }) } } } },
    responses: { 200: json(OkSchema, 'Logged in'), 401: err('Wrong credentials'), 403: err('Foreign origin'), 429: err('Too many attempts (see Retry-After)') },
  }), (c) => exclusive(async () => {
    const origin = c.req.header('origin');
    if (origin !== undefined && !originAllowed(origin, c.req.header('host'))) throw new ApiError(403, 'forbidden', 'Cross-origin request refused');
    const t = now();
    const wait = limiter.blockedFor(t);
    if (wait > 0) throw new ApiError(429, 'too_many_requests', 'Too many failed attempts; try again later', { 'retry-after': String(wait) });
    const { password, user } = c.req.valid('json');
    if (!(await checkPassword(d.db, user, password))) {
      limiter.fail(now());
      d.services.audit.write('anonymous', 'login.failed', user);
      throw new ApiError(401, 'invalid_credentials', 'Invalid credentials');
    }
    limiter.success();
    const session = createSession(d.db, now());
    setCookie(c, SESSION_COOKIE, session.id, {
      httpOnly: true, sameSite: 'Strict', path: '/', expires: session.expiresAt,
      maxAge: Math.floor((session.expiresAt.getTime() - now().getTime()) / 1000),
    });
    d.services.audit.write('ui', 'login', user);
    return c.json({ ok: true as const }, 200);
  }));

  app.openapi(createRoute({
    method: 'post', path: '/api/logout', tags: ['auth'], summary: 'End the session and clear the cookie',
    security: [{ bearerToken: [] }, { sessionCookie: [] }],
    responses: { 200: json(OkSchema, 'Logged out'), 401: err('Not authenticated') },
  }), (c) => {
    const sid = getCookie(c, SESSION_COOKIE);
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    // só sessões por cookie têm algo a terminar (e a auditar); com token é um no-op
    if (sid && c.get('auth').kind === 'session') {
      deleteSession(d.db, sid);
      d.services.audit.write(c.get('auth').actor, 'logout', c.get('auth').actor);
    }
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(createRoute({
    method: 'get', path: '/api/me', tags: ['auth'], summary: 'Who am I',
    security: [{ bearerToken: [] }, { sessionCookie: [] }],
    responses: { 200: json(z.object({ kind: z.enum(['token', 'session']), actor: z.string(), scopes: z.array(ScopeSchema) }), 'Current credentials'), 401: err('Not authenticated') },
  }), (c) => {
    const a = c.get('auth');
    return c.json({ kind: a.kind, actor: a.actor, scopes: SCOPES.filter((s) => a.scopes.has(s)) }, 200);
  });

  app.openapi(createRoute({
    method: 'get', path: '/api/dashboard', tags: ['system'], summary: 'Dashboard numbers', ...secured('read'),
    responses: { 200: json(DashboardSchema, 'Dashboard'), 401: err('Not authenticated'), 403: err('Missing scope') },
  }), (c) => c.json(d.services.dashboard(), 200));

  app.openapi(createRoute({
    method: 'get', path: '/api/queue', tags: ['runs'], summary: 'Queued runs, oldest first, with position and the reason each still waits', ...secured('read'),
    responses: { 200: json(z.array(QueueItemSchema), 'Queue'), 401: err('Not authenticated'), 403: err('Missing scope') },
  }), (c) => {
    const info = new Map(d.engine.queueInfo().map((i) => [i.runId, i]));
    return c.json(d.services.runs.queue().flatMap(({ logPath: _logPath, ...run }) => {
      const i = info.get(run.id);
      return i ? [{ ...run, position: i.position, reason: i.reason }] : [];
    }), 200);
  });

  app.openapi(createRoute({
    method: 'get', path: '/api/settings', tags: ['system'], summary: 'Effective service settings (read-only: set by HEYAUTO_* variables)', ...secured('read'),
    responses: { 200: json(SettingsSchema, 'Settings'), 401: err('Not authenticated'), 403: err('Missing scope') },
  }), (c) => c.json({
    globalConcurrency: d.config.globalConcurrency, logRetentionDays: d.config.logRetentionDays, tz: d.config.tz, port: d.config.port, editable: false as const,
  }, 200));

  app.openapi(createRoute({
    method: 'get', path: '/api/audit', tags: ['system'], summary: 'Audit log, newest first', ...secured('read'),
    request: { query: z.object({ limit: z.coerce.number().int().min(1).max(1000).default(100) }) },
    responses: { 200: json(z.array(AuditEntrySchema), 'Audit entries'), 401: err('Not authenticated'), 403: err('Missing scope') },
  }), (c) => c.json(d.services.audit.list(c.req.valid('query').limit), 200));

  app.openapi(createRoute({
    method: 'post', path: '/api/killswitch', tags: ['system'], summary: 'Engage the kill switch (cancels queued and running runs)', ...secured('run'),
    request: { body: { required: true, content: { 'application/json': { schema: z.object({ reason: z.string().trim().min(1).max(200) }) } } } },
    responses: { 200: json(OkSchema, 'Engaged'), 401: err('Not authenticated'), 403: err('Missing scope') },
  }), async (c) => {
    await d.engine.engageKillSwitch(c.req.valid('json').reason, c.get('auth').actor);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(createRoute({
    method: 'delete', path: '/api/killswitch', tags: ['system'], summary: 'Release the kill switch', ...secured('admin'),
    responses: { 200: json(OkSchema, 'Released'), 401: err('Not authenticated'), 403: err('Missing scope') },
  }), (c) => {
    d.engine.releaseKillSwitch(c.get('auth').actor);
    return c.json({ ok: true as const }, 200);
  });
}
