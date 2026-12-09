import { existsSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Env } from './context.js';
import { errorBody } from './errors.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};

/** CSP da UI: tudo da mesma origem, sem inline (por isso os componentes não usam `style=`). */
export const UI_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** dist/ui junto ao código compilado (dist/api/ui.js) ou, a correr com tsx, na raiz do repo. */
export function defaultUiDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [resolve(here, '../ui'), resolve(here, '../../dist/ui')];
  return candidates.find((d) => existsSync(join(d, 'index.html'))) ?? candidates[1] as string;
}

/** Resolve o pedido para um ficheiro dentro de `root`, ou undefined. Recusa NUL, barras invertidas, `..` e escapes (incl. codificados). */
export function resolveStatic(root: string, urlPath: string): string | undefined {
  let p: string;
  try { p = decodeURIComponent(urlPath); } catch { return undefined; }
  if (p.includes('\0') || p.includes(String.fromCharCode(92))) return undefined; // NUL e barra invertida
  if (p.split('/').some((s) => s === '..')) return undefined;
  const file = resolve(root, `.${p}`);
  if (file !== root && !file.startsWith(root + sep)) return undefined;
  return file;
}

function isFile(f: string): boolean {
  try { return statSync(f).isFile(); } catch { return false; }
}

/** Ficheiro real (links/junctions resolvidos) tem de ficar dentro da raiz real: um link em dist/ui não serve ficheiros de fora. */
function isInsideRoot(root: string, file: string): boolean {
  try {
    const realRoot = realpathSync(root);
    const real = realpathSync(file);
    return real.startsWith(realRoot + sep);
  } catch { return false; }
}

/** Serve a SPA. Tem de ser registada depois das rotas da API/MCP: o que não for ficheiro nem rota API cai no index.html. */
export function uiRoutes(app: OpenAPIHono<Env>, dirArg: string): void {
  const root = resolve(dirArg);
  const send = async (c: import('hono').Context<Env>, file: string, immutable: boolean) => {
    const body = await readFile(file);
    const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
    return c.body(body, 200, {
      'content-type': type,
      // index.html e ficheiros sem hash revalidam sempre; só /assets/* (nome com hash do build) é cacheável para sempre
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'content-security-policy': UI_CSP,
    });
  };

  app.get('*', async (c) => {
    const path = c.req.path;
    if (path === '/api' || path.startsWith('/api/') || path === '/mcp') return c.json(errorBody('not_found', 'Not found'), 404);
    const file = resolveStatic(root, path === '/' ? '/index.html' : path);
    if (file === undefined) return c.json(errorBody('bad_request', 'Invalid path'), 400);
    if (isFile(file)) {
      if (!isInsideRoot(root, file)) return c.json(errorBody('not_found', 'Not found'), 404);
      return send(c, file, path.startsWith('/assets/'));
    }
    // um pedido com extensão que não existe é um 404 a sério (não devolver HTML no lugar de um .js)
    if (extname(path) !== '') return c.json(errorBody('not_found', 'Not found'), 404);
    const index = join(root, 'index.html');
    if (!isFile(index)) return c.json(errorBody('not_found', 'UI not built (run npm run build)'), 404);
    return send(c, index, false);
  });
}
