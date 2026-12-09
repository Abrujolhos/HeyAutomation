import { z } from '@hono/zod-openapi';

export type ErrorStatus = 400 | 401 | 403 | 404 | 405 | 409 | 413 | 415 | 422 | 429 | 500;

/** Erro previsto: a mensagem é escrita por nós e é segura para o cliente. */
export class ApiError extends Error {
  constructor(
    public readonly status: ErrorStatus,
    public readonly code: string,
    message: string,
    public readonly headers: Record<string, string> = {},
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const ErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
}).openapi('Error');

export function errorBody(code: string, message: string, details?: unknown): z.infer<typeof ErrorSchema> {
  return { error: { code, message, ...(details === undefined ? {} : { details }) } };
}

/** Mensagens fixas por estado; nunca se repete texto vindo de exceções desconhecidas. */
export const STATUS_MESSAGES: Record<number, [string, string]> = {
  400: ['bad_request', 'Invalid request'],
  401: ['unauthorized', 'Authentication required'],
  403: ['forbidden', 'Forbidden'],
  404: ['not_found', 'Not found'],
  405: ['method_not_allowed', 'Method not allowed'],
  409: ['conflict', 'Conflict'],
  413: ['payload_too_large', 'Request body too large'],
  415: ['unsupported_media_type', 'Content-Type must be application/json'],
  422: ['unprocessable', 'Unprocessable'],
  429: ['too_many_requests', 'Too many requests'],
  500: ['internal_error', 'Internal error'],
};
