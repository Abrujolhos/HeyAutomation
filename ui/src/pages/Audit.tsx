import { useState } from 'react';
import { api, type AuditEntry } from '../api';
import { ACTION_LABEL, formatWhen } from '../format';
import { usePoll } from '../hooks';
import { ErrorBlock, LoadingBlock } from '../components/ui';

export function Audit() {
  const [limit, setLimit] = useState(100);
  const [filter, setFilter] = useState('');
  const list = usePoll<AuditEntry[]>(() => api.audit(limit), undefined, [limit]);
  const f = filter.trim().toLowerCase();
  const rows = (list.data ?? []).filter((e) => !f || `${e.actor} ${e.action} ${e.target ?? ''} ${ACTION_LABEL[e.action] ?? ''}`.toLowerCase().includes(f));

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">Quem fez o quê</p>
          <h1>Auditoria</h1>
        </div>
        <p className="muted small">Atualiza de 5 em 5 segundos. Os mais recentes primeiro.</p>
      </div>
      <div className="row toolbar">
        <div className="field field--inline">
          <label htmlFor="audit-filter">Filtrar</label>
          <input id="audit-filter" className="input" type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="ator, ação ou alvo" />
        </div>
        <div className="field field--inline">
          <label htmlFor="audit-limit">Mostrar</label>
          <select id="audit-limit" className="input" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
            <option value={100}>Últimas 100</option><option value={500}>Últimas 500</option><option value={1000}>Últimas 1000</option>
          </select>
        </div>
      </div>
      {list.loading && !list.data ? <LoadingBlock /> : null}
      {list.error ? <ErrorBlock message={list.error.message} stale={list.data !== undefined} onRetry={() => void list.reload()} /> : null}
      {list.data && list.data.length === 0 ? <div className="empty"><p><strong>A auditoria está vazia.</strong></p><p>Pausas, execuções manuais, alterações de configuração, tokens e o kill switch ficam registados aqui.</p></div> : null}
      {list.data && list.data.length > 0 && rows.length === 0 ? <div className="empty"><p>Nada corresponde a “{filter}”.</p></div> : null}
      {rows.length > 0 ? (
        <div className="card table-wrap">
          <table className="table">
            <caption className="sr-only">Registo de auditoria</caption>
            <thead><tr><th scope="col">Quando</th><th scope="col">Quem</th><th scope="col">Ação</th><th scope="col">Alvo</th><th scope="col">Detalhe</th></tr></thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap"><time dateTime={e.ts}>{formatWhen(e.ts)}</time></td>
                  <td><code>{e.actor}</code></td>
                  <td>{ACTION_LABEL[e.action] ?? e.action}<br /><code className="muted small">{e.action}</code></td>
                  <td className="cell-wrap">{e.target ?? '—'}</td>
                  <td className="cell-wrap">{e.detail === null || e.detail === undefined ? '' : <details><summary>Ver</summary><pre className="detail">{JSON.stringify(e.detail, null, 2)}</pre></details>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
