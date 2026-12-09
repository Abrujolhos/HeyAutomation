import { useState } from 'react';
import { api, ApiRequestError, type AutomationView, type QueueItem } from '../api';
import { TRIGGER_LABEL, describeQueueReason, formatRelative, formatWhen } from '../format';
import { usePoll } from '../hooks';
import { Link } from '../nav';
import { ErrorBlock, LoadingBlock } from '../components/ui';

export function Queue({ notify }: { notify: (text: string, tone: 'ok' | 'error') => void }) {
  const q = usePoll<QueueItem[]>(api.queue);
  const autos = usePoll<AutomationView[]>(api.automations);
  const dash = usePoll(api.dashboard);
  const [busy, setBusy] = useState<string | null>(null);
  const names = new Map((autos.data ?? []).map((a) => [a.id, a.name]));

  async function cancel(id: string) {
    setBusy(id);
    try {
      await api.cancelRun(id);
      notify('Execução tirada da fila.', 'ok');
      await q.reload();
    } catch (e) {
      notify(e instanceof ApiRequestError ? e.message : 'Não foi possível cancelar.', 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">À espera de vez</p>
          <h1>Fila</h1>
        </div>
        <p className="muted small">Atualiza de 5 em 5 segundos.{dash.data ? ` A executar agora: ${dash.data.running}.` : ''}</p>
      </div>
      {q.loading && !q.data ? <LoadingBlock /> : null}
      {q.error ? <ErrorBlock message={q.error.message} stale={q.data !== undefined} onRetry={() => void q.reload()} /> : null}
      {q.data && q.data.length === 0 ? (
        <div className="empty"><p><strong>A fila está vazia.</strong></p><p>Quando houver execuções à espera (limite de simultâneas, pausa, outra execução da mesma automação), aparecem aqui com o motivo.</p></div>
      ) : null}
      {q.data && q.data.length > 0 ? (
        <div className="card table-wrap">
          <table className="table">
            <caption className="sr-only">Execuções em fila, por ordem de chegada</caption>
            <thead><tr><th scope="col">Posição</th><th scope="col">Automação</th><th scope="col">Origem</th><th scope="col">Em fila desde</th><th scope="col">Porque espera</th><th scope="col"><span className="sr-only">Ações</span></th></tr></thead>
            <tbody>
              {q.data.map((i) => (
                <tr key={i.id}>
                  <td className="mono"><strong>{i.position}</strong></td>
                  <td><Link to={`/automations/${i.automationId}`}>{names.get(i.automationId) ?? i.automationId}</Link></td>
                  <td>{TRIGGER_LABEL[i.trigger] ?? i.trigger}</td>
                  <td><time dateTime={i.queuedAt}>{formatWhen(i.queuedAt)}</time> <span className="muted small">({formatRelative(i.queuedAt)})</span></td>
                  <td>{describeQueueReason(i.reason)}</td>
                  <td className="cell-actions">
                    <Link to={`/runs/${i.id}`} aria-label={`Ver a execução ${i.id}`}>Ver</Link>{' '}
                    <button type="button" className="btn btn--quiet" disabled={busy === i.id} aria-label={`Tirar da fila a execução ${i.id}`} onClick={() => void cancel(i.id)}>Cancelar</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
