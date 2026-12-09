// hello-heartbeat: escreve um relatório curto em HEYAUTO_OUT_DIR e emite um resumo.
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const mode = process.env.HEYAUTO_MODE === 'live' ? 'live' : 'draft';
const since = process.env.HEYAUTO_SINCE || '';
const outDir = process.env.HEYAUTO_OUT_DIR;

const emit = (event) => console.log(`::heyauto::${JSON.stringify(event)}`);

if (!outDir) {
  console.error('hello-heartbeat: HEYAUTO_OUT_DIR não está definido (corre isto através do HeyAutomation).');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

// Chave de deduplicação: a janela (HEYAUTO_SINCE). Sem janela, a hora arredondada aos 5 minutos.
const slot = new Date(Math.floor(Date.now() / 300000) * 300000).toISOString();
const windowKey = since || slot;
const file = path.join(outDir, `heartbeat-${windowKey.replace(/[^0-9A-Za-z]+/g, '-')}.md`);

emit({ type: 'progress', pct: 50, message: 'A escrever o relatório' });
if (!existsSync(file)) {
  writeFileSync(file, [
    '# Heartbeat',
    '',
    `Janela: ${windowKey}`,
    `Modo: ${mode}`,
    `Escrito em: ${new Date().toISOString()}`,
    '',
    'O HeyAutomation está vivo.',
    '',
  ].join('\n'));
}
emit({ type: 'output', kind: 'report', path: file, title: 'Heartbeat' });
emit({ type: 'summary', text: `Heartbeat registado para a janela ${windowKey} (modo ${mode}).` });
