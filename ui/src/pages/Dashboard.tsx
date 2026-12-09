import { api, type AutomationView, type Dashboard as DashboardData } from '../api';
import { formatPercent, formatRelative, formatWhen } from '../format';
import { usePoll } from '../hooks';
import { ErrorBlock, LoadingBlock } from '../components/ui';
import { KillSwitch } from '../components/KillSwitch';

export function Dashboard({ notify }: { notify: (text: string, tone: 'ok' | 'error') => void }) {
  const dash = usePoll<DashboardData>(api.dashboard);
  const autos = usePoll<AutomationView[]>(api.automations);
  const names = new Map((autos.data ?? []).map((a) => [a.id, a.name]));
  const nameOf = (id: string) => names.get(id) ?? id;
  const d = dash.data;

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">Visão geral</p>
          <h1>Dashboard</h1>
        </div>
        <p className="muted small">Atualiza de 5 em 5 segundos.</p>
      </div>

      {dash.loading && !d ? <LoadingBlock /> : null}
      {dash.error ? <ErrorBlock message={dash.error.message} stale={d !== undefined} onRetry={() => void dash.reload()} /> : null}

      {d ? (
        <div className="stack">
          <KillSwitch state={d.killSwitch} notify={notify} onChanged={() => { void dash.reload(); void autos.reload(); }} />

          <section aria-label="Números das últimas 24 horas" className="metrics">
            <div className="metric">
              <p className="metric__label">Execuções 24 h</p>
              <p className="metric__value">{d.runs24h.total}</p>
              <p className="muted small">{d.runs24h.succeeded} com sucesso · {d.runs24h.failed} falhadas · {d.runs24h.cancelled} canceladas</p>
            </div>
            <div className={d.runs24h.failed > 0 ? 'metric metric--danger' : 'metric'}>
              <p className="metric__label">Taxa de sucesso</p>
              <p className="metric__value">{formatPercent(d.successRate24h)}</p>
              <p className="muted small">{d.successRate24h === null ? 'Ainda sem execuções terminadas' : 'últimas 24 horas'}</p>
            </div>
            <div className="metric">
              <p className="metric__label">Na fila</p>
              <p className="metric__value">{d.queued}</p>
              <p className="muted small">à espera de vez</p>
            </div>
            <div className="metric">
              <p className="metric__label">Em curso</p>
              <p className="metric__value">{d.running}</p>
              <p className="muted small">a executar agora</p>
            </div>
            <div className={d.late.length > 0 ? 'metric metric--warn' : 'metric'}>
              <p className="metric__label">Atrasadas</p>
              <p className="metric__value">{d.late.length}</p>
              <p className="muted small">{d.late.length === 0 ? 'nenhuma' : d.late.map(nameOf).join(', ')}</p>
            </div>
          </section>

          <section className="card" aria-labelledby="next-title">
            <h2 id="next-title">Próximas execuções</h2>
            {d.nextRuns.length === 0 ? (
              <p className="muted">Não há execuções agendadas. As automações só manuais aparecem na lista de automações.</p>
            ) : (
              <ul className="plain-list">
                {d.nextRuns.map((n) => (
                  <li key={`${n.id}-${n.at}`}>
                    <span>{nameOf(n.id)}</span>
                    <span className="muted mono"><time dateTime={n.at}>{formatWhen(n.at)}</time> ({formatRelative(n.at)})</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </>
  );
}
