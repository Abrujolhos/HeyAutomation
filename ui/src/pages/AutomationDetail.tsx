import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiRequestError, type AutomationView, type ConfigState, type RunSummary, type Trigger } from '../api';
import { AUTOMATION_LABEL, MODE_LABEL, RUN_LABEL, describeTrigger, formatDuration, formatRelative, formatWhen } from '../format';
import { usePoll } from '../hooks';
import { Link } from '../nav';
import { Badge, Dialog, ErrorBlock, LoadingBlock } from '../components/ui';
import { SchemaForm } from '../components/SchemaForm';
import { sameValues, validateValues } from '../schemaform';

type Notify = (text: string, tone: 'ok' | 'error') => void;

export function AutomationDetail({ id, notify }: { id: string; notify: Notify }) {
  const view = usePoll<AutomationView>(() => api.automation(id));
  const runs = usePoll<RunSummary[]>(() => api.runs({ automationId: id, limit: 20 }));
  const kill = usePoll(api.dashboard);
  const a = view.data;
  const killed = kill.data?.killSwitch.engaged === true;
  const [busy, setBusy] = useState(false);

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      notify(label, 'ok');
      await Promise.all([view.reload(), runs.reload()]);
    } catch (e) {
      notify(e instanceof ApiRequestError ? e.message : 'Não foi possível concluir.', 'error');
    } finally {
      setBusy(false);
    }
  }

  if (view.error?.status === 404) {
    return (
      <>
        <p><Link to="/automations">← Automações</Link></p>
        <div className="empty"><p><strong>Esta automação não existe.</strong></p><p>Pode ter sido apagada ou o nome está errado.</p></div>
      </>
    );
  }

  const st = a ? AUTOMATION_LABEL[a.status] : undefined;
  const invalid = a?.status === 'invalid';
  return (
    <>
      <p className="crumb"><Link to="/automations">← Automações</Link></p>
      {view.loading && !a ? <LoadingBlock /> : null}
      {view.error ? <ErrorBlock message={view.error.message} stale={a !== undefined} onRetry={() => void view.reload()} /> : null}

      {a && st ? (
        <div className="stack">
          <div className="page-head">
            <div>
              <p className="eyebrow">Automação</p>
              <h1>{a.name}</h1>
              <p className="muted">{a.description || 'Sem descrição.'}</p>
              <p className="row">
                <Badge tone={st.tone}>{st.text}</Badge>
                {a.sendsExternal ? <Badge tone="warn">Envia para fora</Badge> : null}
                <code className="muted small">{a.id}</code>
              </p>
            </div>
            <div className="row">
              <button type="button" className="btn btn--primary" disabled={invalid || killed || a.paused || busy}
                title={invalid ? 'Corrige o automation.yaml primeiro' : killed ? 'Kill switch ligado' : a.paused ? 'Retoma a automação para a executar' : undefined}
                onClick={() => void act(`${a.name}: execução pedida.`, async () => {
                  const r = await api.run(a.id);
                  if (r.status === 'skipped' || r.error) throw new ApiRequestError(0, 'skipped', r.error ?? 'A execução foi ignorada.');
                })}>Executar agora</button>
            </div>
          </div>

          {killed ? <p className="msg msg--error" role="status">Kill switch ligado: nenhuma automação pode correr.</p> : null}
          {invalid ? <p className="msg msg--error" role="alert">{a.error ?? 'automation.yaml inválido.'}</p> : null}

          <div className="grid-2">
            <section className="card" aria-labelledby="sched-title">
              <h2 id="sched-title">Horário e modo</h2>
              <dl className="dl">
                <dt>Quando corre</dt>
                <dd>
                  {a.triggers.length === 0 ? <span className="muted">Sem gatilhos.</span> : (
                    <ul className="plain-list plain-list--tight">{a.triggers.map((t: Trigger, i) => <li key={i}>{describeTrigger(t)}</li>)}</ul>
                  )}
                </dd>
                <dt>Próxima execução</dt>
                <dd>{a.nextRunAt
                  ? <><time dateTime={a.nextRunAt}>{formatWhen(a.nextRunAt)}</time> <span className="muted">({formatRelative(a.nextRunAt)})</span></>
                  : <span className="muted">{a.paused ? 'Em pausa' : 'Só manual'}</span>}</dd>
                <dt>Modo</dt>
                <dd>{MODE_LABEL[a.mode] ?? a.mode}{a.modeReason ? <p className="muted small">Modo efetivo: rascunho. {a.modeReason}</p> : null}</dd>
                <dt>Sucesso (7 dias)</dt>
                <dd>{a.successRate7d === null ? <span className="muted">Sem execuções terminadas</span> : `${Math.round(a.successRate7d * 100)}%`}</dd>
              </dl>
            </section>

            <PauseCard a={a} busy={busy} disabled={invalid} onPause={(opts) => act(`${a.name}: em pausa.`, () => api.pause(a.id, opts))}
              onResume={() => act(`${a.name}: retomada.`, () => api.resume(a.id))} />
          </div>

          {a.hasConfig ? <ConfigCard id={a.id} notify={notify} /> : (
            <section className="card" aria-labelledby="cfg-title"><h2 id="cfg-title">Configuração</h2><p className="muted">Esta automação não declara <code>config_schema</code>, por isso não tem configuração editável.</p></section>
          )}

          <section className="card" aria-labelledby="hist-title">
            <h2 id="hist-title">Histórico de execuções</h2>
            {runs.loading && !runs.data ? <LoadingBlock /> : null}
            {runs.error ? <ErrorBlock message={runs.error.message} stale={runs.data !== undefined} onRetry={() => void runs.reload()} /> : null}
            {runs.data && runs.data.length === 0 ? <p className="muted">Ainda não houve execuções. Usa “Executar agora”.</p> : null}
            {runs.data && runs.data.length > 0 ? (
              <div className="table-wrap">
                <table className="table">
                  <caption className="sr-only">Últimas 20 execuções, da mais recente para a mais antiga</caption>
                  <thead><tr><th scope="col">Execução</th><th scope="col">Estado</th><th scope="col">Início</th><th scope="col">Duração</th><th scope="col">Motivo</th></tr></thead>
                  <tbody>
                    {runs.data.map((r) => (
                      <tr key={r.id}>
                        <td><Link to={`/runs/${r.id}`}><code>{r.id}</code></Link></td>
                        <td><Badge tone={RUN_LABEL[r.status].tone}>{RUN_LABEL[r.status].text}</Badge></td>
                        <td>{formatWhen(r.startedAt ?? r.queuedAt)}</td>
                        <td className="mono">{formatDuration(r.durationMs) || '—'}</td>
                        <td className="cell-err">{r.error ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        </div>
      ) : null}
    </>
  );
}

function PauseCard({ a, busy, disabled, onPause, onResume }: {
  a: AutomationView; busy: boolean; disabled: boolean; onPause: (o: { until?: string; reason?: string }) => Promise<void>; onResume: () => Promise<void>;
}) {
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    const opts: { until?: string; reason?: string } = {};
    if (until) {
      const d = new Date(until);
      if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) { setError('A data de fim da pausa tem de estar no futuro.'); return; }
      opts.until = d.toISOString();
    }
    if (reason.trim()) opts.reason = reason.trim();
    await onPause(opts);
    setUntil(''); setReason('');
  }

  return (
    <section className="card" aria-labelledby="pause-title">
      <h2 id="pause-title">Pausa</h2>
      {a.paused ? (
        <div className="stack-sm">
          <p><Badge tone="warn">Em pausa</Badge></p>
          <dl className="dl">
            <dt>Motivo</dt><dd>{a.pauseReason ?? '—'}</dd>
            <dt>Até</dt><dd>{a.pausedUntil ? <time dateTime={a.pausedUntil}>{formatWhen(a.pausedUntil)}</time> : 'Até a retomares'}</dd>
          </dl>
          <p><button type="button" className="btn btn--primary" disabled={busy} onClick={() => void onResume()}>Retomar</button></p>
        </div>
      ) : (
        <form onSubmit={(e) => void submit(e)}>
          <p className="muted small field-gap">Sem data, a pausa dura até a retomares. As execuções em fila desta automação são canceladas.</p>
          <div className="field">
            <label htmlFor="pause-until">Pausar até (opcional)</label>
            <input id="pause-until" className="input" type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} disabled={disabled} />
          </div>
          <div className="field">
            <label htmlFor="pause-reason">Motivo (opcional)</label>
            <input id="pause-reason" className="input" type="text" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} disabled={disabled} />
          </div>
          {error ? <p className="msg msg--error" role="alert">{error}</p> : null}
          <button type="submit" className="btn" disabled={busy || disabled}>Pausar</button>
        </form>
      )}
    </section>
  );
}

function ConfigCard({ id, notify }: { id: string; notify: Notify }) {
  const remote = usePoll<ConfigState>(() => api.config(id));
  const [base, setBase] = useState<ConfigState | null>(null);   // o que foi carregado para o formulário
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [badKeys, setBadKeys] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<{ expected: number; current: number } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const dirty = base !== null && !sameValues(draft, base.values);
  const stale = base !== null && remote.data !== undefined && remote.data.version !== base.version;

  useEffect(() => {
    const r = remote.data;
    if (!r) return;
    // primeira carga, ou alguém (outra janela, um token) alterou e eu não tenho edições por gravar: acompanha
    if (base === null || (!dirty && r.version !== base.version)) { setBase(r); setDraft(r.values); setErrors({}); setFormKey((k) => k + 1); }
  }, [remote.data, base, dirty]);

  const clientErrors = useMemo(() => (base?.schema ? validateValues(base.schema, draft) : {}), [base, draft]);
  const shownErrors = { ...clientErrors, ...errors };

  function adopt(r: ConfigState) { setBase(r); setDraft(r.values); setErrors({}); setConflict(null); setConfirmDiscard(false); setBadKeys([]); setFormKey((k) => k + 1); }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!base) return;
    if (Object.keys(clientErrors).length > 0) { setErrors({}); notify('Corrige os campos assinalados antes de gravar.', 'error'); return; }
    setSaving(true);
    setErrors({});
    try {
      const r = await api.saveConfig(id, draft, base.version);
      notify(`Configuração gravada (versão ${r.version}).`, 'ok');
      setConflict(null);
      const fresh = await api.config(id);
      adopt(fresh);
      await remote.reload();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409 && err.code === 'version_conflict') {
        const d = err.details as { expected?: number; current?: number } | undefined;
        setConflict({ expected: d?.expected ?? base.version, current: d?.current ?? base.version });
      } else if (err instanceof ApiRequestError && err.status === 422) {
        const issues = Array.isArray(err.details) ? err.details.map(String) : [];
        // o servidor devolve "/campo mensagem": mostra junto do campo, ou no topo se não der
        const per: Record<string, string> = {};
        for (const m of issues) {
          const match = /^\/([^/\s]*)\s+(.*)$/.exec(m);
          if (match && match[1]) per[match[1]] = match[2] ?? m; else per[''] = per[''] ? `${per['']} ${m}` : m;
        }
        setErrors(Object.keys(per).length ? per : { '': err.message });
        notify('O servidor recusou a configuração: vê os campos assinalados.', 'error');
      } else {
        notify(err instanceof ApiRequestError ? err.message : 'Não foi possível gravar.', 'error');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-labelledby="cfg-title">
      <div className="row row--between">
        <h2 id="cfg-title">Configuração</h2>
        {base ? <p className="muted small">Versão {base.version}</p> : null}
      </div>
      {remote.loading && !base ? <LoadingBlock /> : null}
      {remote.error && !base ? <ErrorBlock message={remote.error.message} onRetry={() => void remote.reload()} /> : null}

      {conflict ? (
        <div className="msg msg--warn" role="alert">
          <p><strong>A configuração mudou entretanto.</strong> Abriste a versão {conflict.expected}, mas já vai na versão {conflict.current}. Nada foi gravado.</p>
          <p className="row">
            <button type="button" className="btn" onClick={() => { const r = remote.data; if (r) adopt(r); void remote.reload(); }}>Carregar a versão atual (perde as minhas edições)</button>
            <button type="button" className="btn btn--quiet" onClick={() => setConflict(null)}>Manter as minhas edições e decidir</button>
          </p>
        </div>
      ) : stale && dirty ? (
        <p className="msg msg--warn" role="status">Alguém gravou a versão {remote.data?.version} enquanto editavas a versão {base?.version}. Se gravares agora, vais receber um conflito.</p>
      ) : null}

      {base ? (
        <form onSubmit={(e) => void save(e)} noValidate>
          <SchemaForm key={formKey} schema={base.schema} values={draft} onChange={setDraft} errors={shownErrors} onValidityChange={setBadKeys} disabled={saving} />
          <div className="dialog__actions dialog__actions--start">
            <button type="submit" className="btn btn--primary" disabled={!dirty || saving || badKeys.length > 0}>Gravar configuração</button>
            <button type="button" className="btn" disabled={!dirty || saving} onClick={() => setConfirmDiscard(true)}>Descartar alterações</button>
            {badKeys.length > 0 ? <span className="muted small" role="status">Há texto por corrigir (JSON ou número inválido).</span> : null}
          </div>
        </form>
      ) : null}

      <Dialog open={confirmDiscard} onClose={() => setConfirmDiscard(false)} title="Descartar alterações?">
        <p>Os valores voltam aos que estão gravados (versão {base?.version}).</p>
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={() => setConfirmDiscard(false)}>Continuar a editar</button>
          <button type="button" className="btn btn--primary" onClick={() => { if (base) adopt(base); }}>Descartar</button>
        </div>
      </Dialog>
    </section>
  );
}
