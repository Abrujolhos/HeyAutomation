import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { secured, type ApiDeps, type Env } from '../context.js';
import { hasScope } from '../auth.js';
import { InvalidSinceError } from '../../engine/engine.js';
import { ApiError, ErrorSchema } from '../errors.js';
import { AutomationIdParam, AutomationViewSchema, OkSchema, RUN_STATUSES } from '../schemas.js';

const json = <T extends z.ZodType>(schema: T, description: string) => ({ content: { 'application/json': { schema } }, description });
const err = (description: string) => json(ErrorSchema, description);
const common = { 401: err('Not authenticated'), 403: err('Missing scope'), 404: err('Unknown automation') };

export function automationRoutes(app: OpenAPIHono<Env>, d: ApiDeps): void {
  const exists = (id: string): void => {
    if (!d.services.automations.get(id)) throw new ApiError(404, 'not_found', 'Unknown automation');
  };

  app.openapi(createRoute({
    method: 'get', path: '/api/automations', tags: ['automations'], summary: 'List automations', ...secured('read'),
    responses: { 200: json(z.array(AutomationViewSchema), 'Automations'), 401: common[401], 403: common[403] },
  }), (c) => c.json(d.services.automations.list(), 200));

  app.openapi(createRoute({
    method: 'get', path: '/api/automations/{id}', tags: ['automations'], summary: 'One automation', ...secured('read'),
    request: { params: AutomationIdParam },
    responses: { 200: json(AutomationViewSchema, 'Automation'), ...common },
  }), (c) => {
    const a = d.services.automations.get(c.req.valid('param').id);
    if (!a) throw new ApiError(404, 'not_found', 'Unknown automation');
    return c.json(a, 200);
  });

  app.openapi(createRoute({
    method: 'post', path: '/api/automations/{id}/pause', tags: ['automations'], summary: 'Pause (optionally until a time)', ...secured('config'),
    request: {
      params: AutomationIdParam,
      body: { required: false, content: { 'application/json': { schema: z.object({
        until: z.iso.datetime({ offset: true }).optional(), reason: z.string().trim().min(1).max(200).optional(),
      }) } } },
    },
    responses: { 200: json(OkSchema, 'Paused'), ...common },
  }), (c) => {
    const { id } = c.req.valid('param');
    exists(id);
    const body = c.req.valid('json');
    d.engine.pause(id, c.get('auth').actor, body.until ? new Date(body.until) : undefined, body.reason);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(createRoute({
    method: 'post', path: '/api/automations/{id}/resume', tags: ['automations'], summary: 'Resume', ...secured('config'),
    request: { params: AutomationIdParam },
    responses: { 200: json(OkSchema, 'Resumed'), ...common },
  }), (c) => {
    const { id } = c.req.valid('param');
    exists(id);
    d.engine.resume(id, c.get('auth').actor);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(createRoute({
    method: 'post', path: '/api/automations/{id}/run', tags: ['automations'], summary: 'Run now (manual trigger)', ...secured('run'),
    request: {
      params: AutomationIdParam,
      body: { required: false, content: { 'application/json': { schema: z.object({
        force: z.boolean().optional().openapi({ description: 'Run even if the automation is paused.' }),
        since: z.iso.datetime({ offset: true }).optional(),
      }) } } },
    },
    responses: {
      202: json(z.object({ runId: z.string(), status: z.enum(RUN_STATUSES), error: z.string().nullable() }), 'Accepted: the run is queued (or recorded as skipped, see status)'),
      ...common,
    },
  }), (c) => {
    const { id } = c.req.valid('param');
    exists(id);
    const body = c.req.valid('json');
    // forçar uma automação pausada passa por cima de uma decisão de config: exige esse âmbito (o kill switch continua a bloquear no motor)
    if (body.force && d.engine.isPaused(id) && !hasScope(c.get('auth').scopes, 'config')) throw new ApiError(403, 'forbidden', 'Missing scope: config');
    // o motor escreve a linha de auditoria do pedido manual; a rota não repete
    let run;
    try {
      run = d.engine.enqueue(id, 'manual', {
        actor: c.get('auth').actor, ...(body.force ? { force: true } : {}), ...(body.since ? { since: new Date(body.since) } : {}),
      });
    } catch (e) {
      if (e instanceof InvalidSinceError) throw new ApiError(400, 'bad_request', e.message);
      throw e;
    }
    return c.json({ runId: run.id, status: run.status, error: run.error }, 202);
  });

  app.openapi(createRoute({
    method: 'get', path: '/api/automations/{id}/config', tags: ['config'], summary: 'Config schema, values and version', ...secured('read'),
    request: { params: AutomationIdParam },
    responses: { 200: json(z.object({ schema: z.unknown(), values: z.record(z.string(), z.unknown()), version: z.number() }), 'Config'), ...common },
  }), (c) => {
    const { id } = c.req.valid('param');
    exists(id);
    return c.json(d.services.config.get(id), 200);
  });

  app.openapi(createRoute({
    method: 'put', path: '/api/automations/{id}/config', tags: ['config'], summary: 'Replace config values (optimistic concurrency by version)', ...secured('config'),
    request: {
      params: AutomationIdParam,
      body: { required: true, content: { 'application/json': { schema: z.object({
        values: z.record(z.string(), z.unknown()), version: z.number().int().min(0),
      }) } } },
    },
    responses: { 200: json(z.object({ version: z.number() }), 'Saved'), 409: err('Stale version'), 422: err('Does not match the schema'), ...common },
  }), (c) => {
    const { id } = c.req.valid('param');
    exists(id);
    const { values, version } = c.req.valid('json');
    return c.json(d.services.config.set(id, values, c.get('auth').actor, version), 200);
  });
}
