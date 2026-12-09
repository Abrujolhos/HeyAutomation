import { useState } from 'react';
import { api, ApiRequestError, type AutomationView } from '../api';
import { AUTOMATION_LABEL, RUN_LABEL, formatDuration, formatRelative, formatWhen } from '../format';
import { usePoll } from '../hooks';
import { Link } from '../nav';
import { Badge, ErrorBlock, LoadingBlock, Switch } from '../components/ui';

export function Automations({ notify }: { notify: (text: string, tone: 'ok' | 'error') => void }) {
  const list = usePoll<AutomationView[]>(api.automations);
  const kill = usePoll(api.dashboard);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const killed = kill.data?.killSwitch.engaged === true;

  async function act(id: string, label: string, fn: () => Promise<unknown>) {
    setBusy((s) => new Set(s).add(id));
    try {
      await fn();
      notify(label, 'ok');
      await list.reload();
    } catch (e) {
      notify(e instanceof ApiRequestError ? e.message : 'Não foi possível concluir.', 'error');
    } finally {
      setBusy((s) => { const n = new Set(s); n.delete(id); return n; });
    }
  }

  const data = list.data;
  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">Tudo o que corre</p>
          <h1>Automações</h1>
        </div>
        <p className="muted small">Atualiza de 5 em 5 segundos.</p>
      </div>

      {killed ? <p className="msg msg--error" role="status">Kill switch ligado: nenhuma automação pode correr.</p> : null}
      {list.loading && !data ? <LoadingBlock /> : null}
      {list.error ? <ErrorBlock message={list.error.message} stale={data !== undefined} onRetry={() => void list.reload()} /> : null}

      {data && data.length === 0 ? (
        <div className="empty">
          <p><strong>Ainda não há automações.</strong></p>
          <p>Cria a primeira com <code>npm run heyauto -- new &lt;id&gt;</code> ou <code>heyauto workspace init</code> para copiar os exemplos.</p>
        </div>
      ) : null}

      {data && data.length > 0 ? (
        <ul className="auto-list" aria-label="Lista de automações">
          {data.map((a) => {
            const st = AUTOMATION_LABEL[a.status];
            const invalid = a.status === 'invalid';
            const pending = busy.has(a.id);
            const runBlocked = invalid || killed || a.paused;
            return (
              <li key={a.id} className="auto">
                <div>
                  <p className="auto__name"><Link to={`/automations/${a.id}`}>{a.name}</Link></p>
                  <p className="auto__desc">{a.description || 'Sem descrição.'}</p>
                  <p className="row">
                    <Badge tone={st.tone}>{st.text}</Badge>
                    {a.sendsExternal ? <Badge tone="warn">Envia para fora</Badge> : null}
                    {a.paused && a.pauseReason ? <span className="muted small">Pausa: {a.pauseReason}</span> : null}
                  </p>
                  {invalid ? <p className="auto__err" role="alert">{a.error ?? 'automation.yaml inválido.'}</p> : null}
                </div>
                <div className="kv">
                  <span className="kv__label">Último resultado</span>
                  {a.lastRun ? (
                    <>
                      <span><Badge tone={RUN_LABEL[a.lastRun.status].tone}>{RUN_LABEL[a.lastRun.status].text}</Badge></span>
                      <span className="muted">{formatWhen(a.lastRun.finishedAt ?? a.lastRun.queuedAt)}{a.lastRun.durationMs !== null ? ` · ${formatDuration(a.lastRun.durationMs)}` : ""}</span>
                      {a.lastRun.error ? <span className="auto__err">{a.lastRun.error}</span> : null}
                    </>
                  ) : <span className="muted">Nunca correu</span>}
                </div>
                <div className="kv">
                  <span className="kv__label">Próxima execução</span>
                  {a.nextRunAt
                    ? <span><time dateTime={a.nextRunAt}>{formatWhen(a.nextRunAt)}</time> <span className="muted">({formatRelative(a.nextRunAt)})</span></span>
                    : <span className="muted">{a.paused ? 'Em pausa' : 'Só manual'}</span>}
                </div>
                <div className="auto__actions">
                  <Switch
                    checked={!a.paused && !invalid}
                    disabled={invalid || pending}
                    label={invalid ? `Inválida: ${a.name}. Não pode ser ativada` : `${a.paused ? 'Em pausa' : 'Ativa'}: ${a.name}. Clica para ${a.paused ? 'retomar' : 'pausar'}`}
                    onChange={(next) => void act(a.id, next ? `${a.name}: retomada.` : `${a.name}: em pausa.`, () => (next ? api.resume(a.id) : api.pause(a.id)))}
                  />
                  <button
                    type="button" className="btn"
                    disabled={runBlocked || pending}
                    title={invalid ? 'Corrige o automation.yaml primeiro' : killed ? 'Kill switch ligado' : a.paused ? 'Retoma a automação para a executar' : undefined}
                    aria-label={`Executar agora: ${a.name}`}
                    onClick={() => void act(a.id, `${a.name}: execução pedida.`, async () => {
                      const r = await api.run(a.id);
                      if (r.status === 'skipped' || r.error) throw new ApiRequestError(0, 'skipped', r.error ?? 'A execução foi ignorada.');
                    })}
                  >Executar agora</button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}
