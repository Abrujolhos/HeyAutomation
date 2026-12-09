// Automação: __ID__
// Contrato com o HeyAutomation (variáveis HEYAUTO_*). Ver ../RULES.md.
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const mode = process.env.HEYAUTO_MODE === 'live' ? 'live' : 'draft';
const since = process.env.HEYAUTO_SINCE || '';
const outDir = process.env.HEYAUTO_OUT_DIR;

function emit(event) {
  console.log(`::heyauto::${JSON.stringify(event)}`);
}

function fail(message) {
  console.error(`__ID__: ${message}`);
  process.exit(1);
}

if (!outDir) fail('HEYAUTO_OUT_DIR não está definido (corre isto através do HeyAutomation).');
mkdirSync(outDir, { recursive: true });

// Idempotência: o nome do resultado depende da janela (HEYAUTO_SINCE). Repetir a mesma janela
// não cria duplicados.
const key = (since || 'sem-janela').replace(/[^0-9A-Za-z]+/g, '-');
const reportPath = path.join(outDir, `relatorio-${key}.md`);

if (!existsSync(reportPath)) {
  // TODO: o trabalho real. Se enviar algo para fora, só o faz com mode === 'live'.
  writeFileSync(reportPath, `# __NAME__\n\nJanela: ${since || 'n/a'}\nModo: ${mode}\n`);
}

emit({ type: 'output', kind: 'report', path: reportPath, title: 'Relatório' });
emit({ type: 'summary', text: `Concluído em modo ${mode}.` });
