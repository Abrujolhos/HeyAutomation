import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOpenApiDocument, createApp } from '../src/api/app.js';

// Os handlers nunca correm: só é preciso o registo das rotas.
const app = createApp({ services: {} as never, engine: {} as never, db: {} as never, config: { port: 4747 } as never });
const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'openapi.json');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `${JSON.stringify(buildOpenApiDocument(app), null, 2)}\n`);
console.log(`wrote ${file}`);
