import type { AutomationStatus, QueueReason, RunStatus, Scope, Trigger } from './api';

const dateTime = new Intl.DateTimeFormat('pt-PT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const rtf = new Intl.RelativeTimeFormat('pt-PT', { numeric: 'auto' });

export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : dateTime.format(d);
}

export function formatRelative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const s = Math.round((t - now) / 1000);
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(s, 'second');
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return '';
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

export function formatPercent(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

export type Tone = 'ok' | 'warn' | 'danger' | 'brand' | 'neutral';

export const RUN_LABEL: Record<RunStatus, { text: string; tone: Tone }> = {
  queued: { text: 'Em fila', tone: 'neutral' },
  running: { text: 'A executar', tone: 'brand' },
  waiting_approval: { text: 'À espera de aprovação', tone: 'warn' },
  succeeded: { text: 'Sucesso', tone: 'ok' },
  failed: { text: 'Falhou', tone: 'danger' },
  cancelled: { text: 'Cancelada', tone: 'neutral' },
  skipped: { text: 'Ignorada', tone: 'neutral' },
  missed: { text: 'Falhada (não correu)', tone: 'warn' },
  lost: { text: 'Perdida', tone: 'danger' },
};

export const AUTOMATION_LABEL: Record<AutomationStatus, { text: string; tone: Tone }> = {
  idle: { text: 'Em espera', tone: 'neutral' },
  running: { text: 'A executar', tone: 'brand' },
  queued: { text: 'Em fila', tone: 'neutral' },
  paused: { text: 'Em pausa', tone: 'warn' },
  late: { text: 'Atrasada', tone: 'warn' },
  invalid: { text: 'Inválida', tone: 'danger' },
};

export const MODE_LABEL: Record<string, string> = {
  draft_only: 'Só rascunho: nunca envia para fora',
  approval: 'Com aprovação antes de enviar',
  auto: 'Automático',
};

export function describeTrigger(t: Trigger): string {
  if (t.type === 'schedule') return `Horário: ${t.cron ?? '?'}${t.tz ? ` (${t.tz})` : ''}`;
  if (t.type === 'at_boot') return 'Ao arrancar o serviço';
  return 'Manual';
}

export const TRIGGER_LABEL: Record<string, string> = {
  schedule: 'Horário', at_boot: 'Ao arrancar', manual: 'Manual', catchup: 'Recuperação', retry: 'Nova tentativa',
};

export function describeQueueReason(r: QueueReason): string {
  switch (r.code) {
    case 'kill_switch': return 'Kill switch ligado: nada arranca.';
    case 'automation_missing': return 'A automação já não existe.';
    case 'automation_invalid': return 'O manifesto da automação tem erros; a execução espera que seja corrigido.';
    case 'paused': return 'A automação está em pausa.';
    case 'same_automation_running': return 'Já há uma execução desta automação a correr; esta espera por ela.';
    case 'not_before': return `Espera a hora marcada (${formatWhen(r.until)}).`;
    case 'lock_busy': return `Outra automação está a usar o recurso partilhado “${r.lock}”.`;
    case 'global_concurrency': return `Limite global de ${r.limit} execuções em simultâneo atingido.`;
    case 'next_tick': return 'Vai arrancar no próximo ciclo (até 1 segundo).';
  }
}

export const SCOPE_LABEL: Record<Scope, string> = {
  read: 'Ler (ver tudo)', run: 'Executar e cancelar', config: 'Alterar configuração e pausas', approve: 'Aprovar envios', admin: 'Administrar (tokens, kill switch)',
};

export const ACTION_LABEL: Record<string, string> = {
  'run.enqueue': 'Execução pedida', 'run.cancel': 'Execução cancelada', 'automation.pause': 'Automação pausada', 'automation.resume': 'Automação retomada',
  'config.set': 'Configuração alterada', 'killswitch.engage': 'Kill switch ligado', 'killswitch.release': 'Kill switch desligado',
  'token.create': 'Token criado', 'token.revoke': 'Token revogado', 'secret.set': 'Segredo definido', 'secret.rm': 'Segredo apagado', 'secret.config': 'Definições dos segredos alteradas', login: 'Sessão iniciada', logout: 'Sessão terminada', 'login.failed': 'Início de sessão falhado',
};
