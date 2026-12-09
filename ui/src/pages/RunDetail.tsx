import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiRequestError, type AutomationView, type HeyEvent, type RunDetail as RunData } from '../api';
import { RUN_LABEL, TRIGGER_LABEL, describeQueueReason, formatDuration, formatWhen } from '../format';
import { POLL_MS, usePoll } from '../hooks';
import { Link } from '../nav';
import { createSerialRunner } from '../serialRunner';
import { Badge, Dialog, ErrorBlock, LoadingBlock } from '../components/ui';

type Notify = (text: string, tone: 'ok' | 'error') => void;
const ACTIVE = new Set(['queued', 'running', 'waiting_approval']);
const MAX_LOG_CHARS = 400_000; // o ecrã guarda só o fim; o ficheiro completo continua no disco

/** Log em direto: 1.º pedido pelo fim (tail), depois só o que foi acrescentado (offset = nextOffset). Pára quando a execução termina, depois de um último pedido. */
function useLog(runId: string, active: boolean, enabled: boolean) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const offset = useRef<number | null>(null);
  // sem sobreposição; se a execução termina durante um pedido em curso, o pedido final fica em fila (pendingFinal)
  const fetchRef = useRef<(final?: boolean) => Promise<void>>(async () => undefined);
  useEffect(() => {
    fetchRef.current = createSerialRunner(async () => {
      try {
        const r = await api.log(runId, offset.current === null ? { tail: 500 } : { offset: offset.current });
        // um chunk pode vir cortado ao fim de linha; nextOffset diz de onde continuar
        offset.current = r.nextOffset;
        if (r.text) setText((t) => { const n = t + r.text; return n.length > MAX_LOG_CHARS ? n.slice(n.length - MAX_LOG_CHARS) : n; });
        setError('');
        setLoaded(true);
      } catch (e) {
        setError(e instanceof ApiRequestError ? e.message : 'Não foi possível ler o log.');
      }
    });
  }, [runId]);
  const fetchMore = useCallback((final = false) => fetchRef.current(final), []);

  useEffect(() => {
    if (!enabled) return;
    void fetchMore(!active); // ao passar a terminada, este efeito corre de novo; o pedido final não se perde se houver um em curso
    if (!active) return;
    const t = setInterval(() => { if (!document.hidden) void fetchMore(); }, POLL_MS);
    return () => clearInterval(t);
  }, [enabled, active, fetchMore]);

  return { text, error, loaded, reload: () => fetchMore(true) };
}

export function RunDetail({ id, notify }: { id: string; notify: Notify }) {
  const run = usePoll<RunData>(() => api.runDetail(id));
  const autos = usePoll<AutomationView[]>(api.automations);
  const r = run.data;
  const active = r ? ACTIVE.has(r.status) : true;
  const log = useLog(id, active, r !== undefined);
  const [confirm, setConfirm] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const name = r ? (autos.data ?? []).find((a) => a.id === r.automationId)?.name ?? r.automationId : '';

  async function cancel() {
    setCancelling(true);
    try {
      await api.cancelRun(id);
      notify('Cancelamento pedido.', 'ok');
      setConfirm(false);
      await run.reload();
      await log.reload();
    } catch (e) {
      notify(e instanceof ApiRequestError ? e.message : 'Não foi possível cancelar.', 'error');
    } finally {
      setCancelling(false);
    }
  }

  if (run.error?.status === 404) {
    return (
      <>
        <p className="crumb"><Link to="/automations">← Automações</Link></p>
        <div className="empty"><p><strong>Esta execução não existe.</strong></p><p>Pode ter sido apagada pela retenção de logs.</p></div>
      </>
    );
  }

  const st = r ? RUN_LABEL[r.status] : undefined;
  const events: HeyEvent[] = r?.events ?? [];
  const outputs = events.filter((e): e is Extract<HeyEvent, { type: 'output' }> => e.type === 'output');
  const summary = [...events].reverse().find((e): e is Extract<HeyEvent, { type: 'summary' }> => e.type === 'summary');
  const progress = [...events].reverse().find((e): e is Extract<HeyEvent, { type: 'progress' }> => e.type === 'progress');
  const dur = r?.startedAt && r.finishedAt ? Date.parse(r.finishedAt) - Date.parse(r.startedAt) : null;

  return (
    <>
      <p className="crumb">
        <Link to="/automations">Automações</Link>{r ? <> / <Link to={`/automations/${r.automationId}`}>{name}</Link></> : null}
      </p>
      {run.loading && !r ? <LoadingBlock /> : null}
      {run.error ? <ErrorBlock message={run.error.message} stale={r !== undefined} onRetry={() => void run.reload()} /> : null}

      {r && st ? (
        <div className="stack">
          <div className="page-head">
            <div>
              <p className="eyebrow">Execução</p>
              <h1><code className="h1-code">{r.id}</code></h1>
              <p className="row">
                <Badge tone={st.tone}>{st.text}</Badge>
                <Badge tone={r.mode === 'live' ? 'warn' : 'neutral'}>{r.mode === 'live' ? 'Modo real' : 'Modo rascunho'}</Badge>
              </p>
            </div>
            {active ? <button type="button" className="btn btn--danger" onClick={() => setConfirm(true)}>Cancelar execução</button> : null}
          </div>

          {r.status === 'failed' || r.status === 'lost' || r.status === 'missed' || (r.status === 'cancelled' && r.error) ? (
            <div className="msg msg--error" role="alert">
              <p><strong>{r.status === 'cancelled' ? 'Motivo do cancelamento' : 'Porque falhou'}:</strong> {r.error ?? 'Sem mensagem de erro.'}</p>
              {r.exitCode !== null ? <p>Código de saída: <code>{r.exitCode}</code>. O fim do log está mais abaixo.</p> : null}
            </div>
          ) : null}

          {r.status === 'queued' ? <QueueNotice runId={r.id} /> : null}

          <section className="card" aria-labelledby="info-title">
            <h2 id="info-title">Estado e tempos</h2>
            <dl className="dl dl--wide">
              <dt>Automação</dt><dd><Link to={`/automations/${r.automationId}`}>{name}</Link></dd>
              <dt>Origem</dt><dd>{TRIGGER_LABEL[r.trigger] ?? r.trigger}{r.attempt > 1 ? ` · tentativa ${r.attempt}` : ''}</dd>
              <dt>Em fila</dt><dd>{formatWhen(r.queuedAt)}</dd>
              <dt>Início</dt><dd>{formatWhen(r.startedAt)}</dd>
              <dt>Fim</dt><dd>{formatWhen(r.finishedAt)}</dd>
              <dt>Duração</dt><dd className="mono">{dur !== null ? formatDuration(dur) : '—'}</dd>
              <dt>Janela (desde)</dt><dd>{r.since ? formatWhen(r.since) : '—'}</dd>
              {r.exitCode !== null ? <><dt>Código de saída</dt><dd className="mono">{r.exitCode}</dd></> : null}
            </dl>
            {progress && r.status === 'running' ? (
              <div className="progress-box">
                <label htmlFor="run-progress">{progress.message}</label>
                {progress.pct !== undefined ? <progress id="run-progress" max={100} value={Math.max(0, Math.min(100, progress.pct))}>{progress.pct}%</progress> : null}
              </div>
            ) : null}
          </section>

          <section className="card" aria-labelledby="log-title">
            <div className="row row--between">
              <h2 id="log-title">Log</h2>
              <p className="muted small">{active ? 'Em direto: atualiza de 5 em 5 segundos.' : 'Execução terminada.'}</p>
            </div>
            {log.error ? <p className="msg msg--error" role="alert">{log.error}</p> : null}
            <LogView text={log.text} loaded={log.loaded} active={active} />
          </section>

          <div className="grid-2">
            <section className="card" aria-labelledby="out-title">
              <h2 id="out-title">Resultados</h2>
              {summary ? <p className="summary">{summary.text}</p> : null}
              {outputs.length === 0 ? <p className="muted">{active ? 'Ainda sem resultados.' : 'Esta execução não produziu ficheiros nem ligações.'}</p> : (
                <ul className="plain-list">
                  {outputs.map((o, i) => (
                    <li key={i}>
                      <span><strong>{o.title}</strong> <span className="muted small">({o.kind === 'file' ? 'ficheiro' : o.kind === 'link' ? 'ligação' : 'relatório'})</span></span>
                      <span className="muted small mono cell-wrap">{o.url && /^https?:\/\//i.test(o.url) ? <a href={o.url} rel="noreferrer noopener" target="_blank">{o.url}</a> : (o.path ?? o.url ?? '')}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="card" aria-labelledby="ev-title">
              <h2 id="ev-title">Eventos</h2>
              {(r.eventsTotal ?? events.length) > Math.min(events.length, 100) ? <p className="muted small field-gap">A mostrar os últimos {Math.min(events.length, 100)} de {r.eventsTotal ?? events.length}.</p> : null}
              {events.length === 0 ? <p className="muted">Sem eventos <code>::heyauto::</code> até agora.</p> : (
                <ol className="plain-list">
                  {events.slice(-100).map((e, i) => (
                    <li key={i}>
                      <span><Badge tone="neutral">{e.type === 'progress' ? 'progresso' : e.type === 'output' ? 'resultado' : 'resumo'}</Badge></span>
                      <span className="cell-wrap">{e.type === 'progress' ? `${e.pct !== undefined ? `${e.pct}% · ` : ''}${e.message}` : e.type === 'output' ? e.title : e.text}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        </div>
      ) : null}

      <Dialog open={confirm} onClose={() => setConfirm(false)} title="Cancelar esta execução?" describedBy="cancel-desc">
        <p id="cancel-desc">O processo é terminado já. O que já foi escrito no log e nos resultados fica guardado.</p>
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={() => setConfirm(false)}>Deixar correr</button>
          <button type="button" className="btn btn--danger" disabled={cancelling} onClick={() => void cancel()}>Sim, cancelar</button>
        </div>
      </Dialog>
    </>
  );
}

function QueueNotice({ runId }: { runId: string }) {
  const q = usePoll(api.queue);
  const me = q.data?.find((x) => x.id === runId);
  if (!me) return <p className="msg msg--warn" role="status">Em fila, à espera de vez.</p>;
  return <p className="msg msg--warn" role="status"><strong>Posição {me.position} na fila.</strong> {describeQueueReason(me.reason)} <Link to="/queue">Ver a fila</Link></p>;
}

/** <pre> com o log. Segue o fim enquanto o utilizador não subir; é focável para rolar com o teclado. */
function LogView({ text, loaded, active }: { text: string; loaded: boolean; active: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  if (!loaded) return <LoadingBlock label="A carregar o log…" />;
  if (text === '') return <p className="muted">{active ? 'Ainda sem saída. O log aparece aqui assim que o script escrever.' : 'O script não escreveu nada.'}</p>;
  return (
    <pre ref={ref} className="log" tabIndex={0} role="log" aria-label="Log da execução"
      onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>{text}</pre>
  );
}
