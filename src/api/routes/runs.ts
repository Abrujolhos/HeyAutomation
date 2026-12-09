import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { secured, type ApiDeps, type Env } from '../context.js';
import { ApiError, ErrorSchema } from '../errors.js';
import { OkSchema, RUN_STATUSES, RunDetailSchema, RunIdParam, RunSummarySchema } from '../schemas.js';
import { ID_RE } from '../context.js';

const json = <T extends z.ZodType>(schema: T, description: string) => ({ content: { 'application/json': { schema } }, description });
const err = (description: string) => json(ErrorSchema, description);
const common = { 401: err('Not authenticated'), 403: err('Missing scope'), 404: err('Unknown run') };

export function runRoutes(app: OpenAPIHono<Env>, d: ApiDeps): void {
  const run = (id: string, page?: { limit?: number; offset?: number }) => {
    const r = d.services.runs.get(id, page);
    if (!r) throw new ApiError(404, 'not_found', 'Unknown run');
    return r;
  };

  app.openapi(createRoute({
    method: 'get', path: '/api/runs', tags: ['runs'], summary: 'List runs, newest first (cursor: `before` = run id)', ...secured('read'),
    request: { query: z.object({
      automationId: z.string().max(64).regex(ID_RE).optional(),
      status: z.enum(RUN_STATUSES).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(50),
      before: z.string().max(64).regex(/^[A-Za-z0-9_:.+-]+$/).optional(),
    }) },
    responses: { 200: json(z.array(RunSummarySchema), 'Runs'), 401: common[401], 403: common[403] },
  }), (c) => {
    const q = c.req.valid('query');
    return c.json(d.services.runs.list({
      limit: q.limit, ...(q.automationId ? { automationId: q.automationId } : {}),
      ...(q.status ? { status: q.status } : {}), ...(q.before ? { before: q.before } : {}),
    }), 200);
  });

  app.openapi(createRoute({
    method: 'get', path: '/api/runs/{id}', tags: ['runs'], summary: 'One run with its events (paged: eventsLimit/eventsOffset; default the last 200 plus earlier outputs and summaries)', ...secured('read'),
    request: { params: RunIdParam, query: z.object({
      eventsLimit: z.coerce.number().int().min(1).max(500).optional(),
      eventsOffset: z.coerce.number().int().min(0).optional(),
    }) },
    responses: { 200: json(RunDetailSchema, 'Run'), ...common },
  }), (c) => {
    const q = c.req.valid('query');
    const { logPath: _logPath, ...rest } = run(c.req.valid('param').id, {
      ...(q.eventsLimit !== undefined ? { limit: q.eventsLimit } : {}), ...(q.eventsOffset !== undefined ? { offset: q.eventsOffset } : {}),
    });
    return c.json(rest, 200);
  });

  app.openapi(createRoute({
    method: 'get', path: '/api/runs/{id}/log', tags: ['runs'], summary: 'Log text: last N lines, or from a byte offset', ...secured('read'),
    request: { params: RunIdParam, query: z.object({
      tail: z.coerce.number().int().min(1).max(10_000).optional(),
      offset: z.coerce.number().int().min(0).optional(),
    }) },
    responses: { 200: json(z.object({ text: z.string(), nextOffset: z.number() }), 'Log chunk'), ...common },
  }), (c) => {
    const { id } = c.req.valid('param');
    run(id);
    const q = c.req.valid('query');
    return c.json(d.services.runs.readLog(id, { ...(q.tail !== undefined ? { tail: q.tail } : {}), ...(q.offset !== undefined ? { offset: q.offset } : {}) }), 200);
  });

  app.openapi(createRoute({
    method: 'post', path: '/api/runs/{id}/cancel', tags: ['runs'], summary: 'Cancel a queued or running run', ...secured('run'),
    request: { params: RunIdParam },
    responses: { 200: json(OkSchema, 'Cancelled (or already finished)'), ...common },
  }), async (c) => {
    const { id } = c.req.valid('param');
    run(id);
    await d.engine.cancel(id, c.get('auth').actor);
    return c.json({ ok: true as const }, 200);
  });
}
