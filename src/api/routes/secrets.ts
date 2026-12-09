import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { secured, type ApiDeps, type Env } from '../context.js';
import { ApiError, ErrorSchema } from '../errors.js';
import { OkSchema, SecretInfoSchema, SecretNameParam } from '../schemas.js';
import { isValidSecretName } from '../../secrets/refs.js';
import { SecretError } from '../../secrets/types.js';

const json = <T extends z.ZodType>(schema: T, description: string) => ({ content: { 'application/json': { schema } }, description });
const err = (description: string) => json(ErrorSchema, description);
const common = { 401: err('Not authenticated'), 403: err('Missing scope') };

function checkName(name: string): void {
  if (!isValidSecretName(name)) throw new ApiError(400, 'bad_request', 'Invalid secret name');
}

export function secretRoutes(app: OpenAPIHono<Env>, d: ApiDeps): void {
  app.openapi(createRoute({
    method: 'get', path: '/api/secrets', tags: ['secrets'], summary: 'List secret names and state (never values)', ...secured('config'),
    responses: { 200: json(z.array(SecretInfoSchema), 'Names, whether they exist, and which automations use them'), ...common },
  }), (c) => c.json(d.services.secrets.list(), 200));

  app.openapi(createRoute({
    method: 'put', path: '/api/secrets/{name}', tags: ['secrets'], summary: 'Create or replace a secret in the local vault (DPAPI); the value is never returned', ...secured('admin'),
    request: { params: SecretNameParam, body: { required: true, content: { 'application/json': { schema: z.strictObject({
      value: z.string().min(1).max(16_384).openapi({ description: 'The secret. Stored encrypted for the current Windows user; never returned or logged.' }),
    }) } } } },
    responses: { 200: json(OkSchema, 'Stored'), 400: err('Invalid name or body'), 422: err('Not supported on this platform'), 500: err('Could not store the secret'), ...common },
  }), async (c) => {
    const { name } = c.req.valid('param');
    const { value } = c.req.valid('json');
    checkName(name);
    try {
      await d.services.secrets.set(name, value, c.get('auth').actor);
    } catch (e) {
      if (e instanceof SecretError) {
        if (e.code === 'invalid') throw new ApiError(400, 'bad_request', 'Invalid secret value');
        if (e.code === 'unsupported') throw new ApiError(422, 'unprocessable', 'The local vault only works on Windows');
      }
      console.error(`[api] secret store failed for '${name}': ${e instanceof Error ? e.message : 'unknown error'}`);
      throw new ApiError(500, 'internal_error', 'Could not store the secret');
    }
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(createRoute({
    method: 'delete', path: '/api/secrets/{name}', tags: ['secrets'], summary: 'Delete a secret from the local vault (needs confirm=true)', ...secured('admin'),
    request: { params: SecretNameParam, query: z.object({ confirm: z.literal('true').openapi({ description: 'Must be exactly "true".' }) }) },
    responses: { 200: json(OkSchema, 'Deleted'), 400: err('Invalid name or missing confirm'), 404: err('No such secret'), ...common },
  }), (c) => {
    const { name } = c.req.valid('param');
    checkName(name);
    if (!d.services.secrets.remove(name, c.get('auth').actor)) throw new ApiError(404, 'not_found', 'Unknown secret');
    return c.json({ ok: true as const }, 200);
  });
}
