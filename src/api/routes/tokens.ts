import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { createToken, listTokens, revokeToken } from '../auth.js';
import { secured, type ApiDeps, type Env } from '../context.js';
import { ApiError, ErrorSchema } from '../errors.js';
import { OkSchema, ScopeSchema, TOKEN_NAME_RE, TokenCreatedSchema, TokenIdParam, TokenInfoSchema } from '../schemas.js';

const json = <T extends z.ZodType>(schema: T, description: string) => ({ content: { 'application/json': { schema } }, description });
const err = (description: string) => json(ErrorSchema, description);
const common = { 401: err('Not authenticated'), 403: err('Missing scope') };

export function tokenRoutes(app: OpenAPIHono<Env>, d: ApiDeps): void {
  const now = d.now ?? (() => new Date());

  app.openapi(createRoute({
    method: 'get', path: '/api/tokens', tags: ['tokens'], summary: 'List API tokens (never includes secrets)', ...secured('admin'),
    responses: { 200: json(z.array(TokenInfoSchema), 'Tokens'), ...common },
  }), (c) => c.json(listTokens(d.db), 200));

  app.openapi(createRoute({
    method: 'post', path: '/api/tokens', tags: ['tokens'], summary: 'Create an API token; the secret is returned once', ...secured('admin'),
    request: { body: { required: true, content: { 'application/json': { schema: z.object({
      name: z.string().regex(TOKEN_NAME_RE), scopes: z.array(ScopeSchema).min(1).max(5),
    }) } } } },
    responses: { 201: json(TokenCreatedSchema, 'Created'), ...common },
  }), async (c) => {
    const { name, scopes } = c.req.valid('json');
    const t = await createToken(d.db, name, scopes, now());
    d.services.audit.write(c.get('auth').actor, 'token.create', t.id, { name, scopes: t.scopes });
    return c.json(t, 201);
  });

  app.openapi(createRoute({
    method: 'delete', path: '/api/tokens/{id}', tags: ['tokens'], summary: 'Revoke a token', ...secured('admin'),
    request: { params: TokenIdParam },
    responses: { 200: json(OkSchema, 'Revoked'), 404: err('Unknown or already revoked'), ...common },
  }), (c) => {
    const { id } = c.req.valid('param');
    if (!revokeToken(d.db, id, now())) throw new ApiError(404, 'not_found', 'Unknown token');
    d.services.audit.write(c.get('auth').actor, 'token.revoke', id);
    return c.json({ ok: true as const }, 200);
  });
}
