// SÓ PARA DESENVOLVIMENTO: sobe a API + UI em 127.0.0.1:4748 com dados TEMPORÁRIOS em D:\Temp.
// Nunca toca em D:\HeyAutomation\data nem em D:\HeyAutomation\automations. Uso: npm run build:ui && npm run dev:server
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { serve } from '@hono/node-server';
import { openDb, migrate } from '../src/db/db.js';
import { Engine } from '../src/engine/engine.js';
import { startProcess } from '../src/runner/process.js';
import { loadManifests } from '../src/manifest/loader.js';
import { createServices } from '../src/services/index.js';
import { createApp } from '../src/api/app.js';
import { createUser } from '../src/api/auth.js';
import type { AppConfig } from '../src/config.js';

const HOST = '127.0.0.1';
const PORT = 4748;
const TEMP_ROOT = resolve(process.env.HEYAUTO_DEV_TEMP ?? 'D:/Temp');
const repo = resolve(import.meta.dirname, '..');

mkdirSync(TEMP_ROOT, { recursive: true });
const base = mkdtempSync(join(TEMP_ROOT, 'heyauto-dev-'));
if (!resolve(base).startsWith(TEMP_ROOT + sep) || /HeyAutomation/i.test(base)) throw new Error(`refusing to use ${base}`);

const config: AppConfig = {
  dataDir: join(base, 'data'), automationsDir: join(base, 'automations'), documentsDir: join(base, 'documents'),
  port: PORT, tz: 'Europe/Lisbon', globalConcurrency: 2, logRetentionDays: 30,
};
mkdirSync(config.dataDir, { recursive: true });
cpSync(join(repo, 'templates', 'automations'), config.automationsDir, { recursive: true });
// só no temporário: dar um horário ao heartbeat (para o dashboard mostrar "próximas execuções") e uma automação inválida
const hb = join(config.automationsDir, 'hello-heartbeat', 'automation.yaml');
const manual = '- { type: manual }';
writeFileSync(hb, readFileSync(hb, 'utf8').replace(manual, `${manual}\n  - { type: schedule, cron: "*/5 * * * *", tz: Europe/Lisbon }`));
// só no temporário: config (schema + valores) no heartbeat, e o script passa a mostrar o valor recebido
writeFileSync(hb, readFileSync(hb, 'utf8') + `
config_defaults: { greeting: "Olá", repeat: 1, shout: false, tone: "calmo", tags: [] }
config_schema:
  type: object
  additionalProperties: false
  required: [greeting]
  properties:
    greeting: { type: string, title: Saudação, description: "Texto que o script escreve no log e no resumo.", minLength: 1, maxLength: 40 }
    repeat: { type: integer, title: Repetições, minimum: 1, maximum: 5 }
    shout: { type: boolean, title: Gritar }
    tone: { type: string, title: Tom, enum: [calmo, animado, formal] }
    tags: { type: array, title: Etiquetas, items: { type: string } }
    extra: { type: object, title: Extra (JSON), description: "Qualquer objeto JSON." }
`);
const hbRun = join(config.automationsDir, 'hello-heartbeat', 'run.mjs');
writeFileSync(hbRun, readFileSync(hbRun, 'utf8').replace("emit({ type: 'summary'", `import('node:fs').then(({ readFileSync }) => {
  const cfg = JSON.parse(readFileSync(process.env.HEYAUTO_CONFIG_FILE, 'utf8'));
  const line = Array.from({ length: cfg.repeat ?? 1 }, () => (cfg.shout ? String(cfg.greeting).toUpperCase() : cfg.greeting)).join(' ');
  console.log('config recebida: ' + JSON.stringify(cfg));
  emit({ type: 'summary', text: 'Saudação configurada: ' + line + ' (tom ' + cfg.tone + ')' });
});
if (false) emit({ type: 'summary'`));
// só no temporário: uma execução longa (60 s) para ver o log em direto e o cancelamento
mkdirSync(join(config.automationsDir, 'slow-demo'), { recursive: true });
writeFileSync(join(config.automationsDir, 'slow-demo', 'automation.yaml'), `id: slow-demo
name: Slow demo
description: Demora 60 segundos e escreve uma linha por segundo. Serve para ver o log em direto e cancelar.
kind: script
command: node
args: [run.mjs]
cwd: .
timeout_sec: 120
triggers:
  - { type: manual }
sends_external: false
mode: draft_only
overlap: queue
locks: [demo]
`);
writeFileSync(join(config.automationsDir, 'slow-demo', 'run.mjs'), `for (let i = 1; i <= 60; i++) {
  console.log('passo ' + i + ' de 60');
  console.log('::heyauto::' + JSON.stringify({ type: 'progress', pct: Math.round((i / 60) * 100), message: 'A trabalhar (' + i + '/60)' }));
  await new Promise((r) => setTimeout(r, 1000));
}
console.log('::heyauto::' + JSON.stringify({ type: 'summary', text: 'Terminou os 60 passos.' }));
`);
mkdirSync(join(config.automationsDir, 'broken-demo'), { recursive: true });
writeFileSync(join(config.automationsDir, 'broken-demo', 'automation.yaml'), 'id: broken-demo\nname: Broken demo\ncommand: 42\ntimeout_sec: nope\n');

const db = openDb(join(config.dataDir, 'db.sqlite'));
migrate(db);
const password = randomBytes(9).toString('base64url');
await createUser(db, 'admin', `${password}-dev`);

let loaded = loadManifests(config.automationsDir);
const reload = () => { loaded = loadManifests(config.automationsDir); };
const engine = new Engine({ db, config, manifests: () => loaded.manifests, now: () => new Date(), start: startProcess, newId: () => randomUUID().slice(0, 8) });
const services = createServices({ db, config, engine, manifests: () => loaded.manifests, loadErrors: () => loaded.errors });
const app = createApp({ services, engine, db, config });
engine.recoverOrphans();
engine.startTimer(1000);
setInterval(reload, 5000).unref();

const server = serve({ fetch: app.fetch, hostname: HOST, port: PORT }, () => {
  console.log(`HeyAutomation DEV em http://${HOST}:${PORT}`);
  console.log(`dados temporários: ${base}`);
  console.log(`login: utilizador=admin palavra-passe=${password}-dev`);
});

function stop() {
  engine.stopTimer();
  server.close();
  db.close();
  rmSync(base, { recursive: true, force: true });
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
