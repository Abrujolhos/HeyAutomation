import { useState, type FormEvent } from 'react';
import { api, ApiRequestError, SCOPE_LIST, type Scope, type Settings as SettingsData, type TokenInfo } from '../api';
import { SCOPE_LABEL, formatWhen } from '../format';
import { usePoll } from '../hooks';
import { Badge, Dialog, ErrorBlock, LoadingBlock } from '../components/ui';

type Notify = (text: string, tone: 'ok' | 'error') => void;

export function Settings({ notify }: { notify: Notify }) {
  const s = usePoll<SettingsData>(api.settings);
  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">Serviço e acessos</p>
          <h1>Definições</h1>
        </div>
      </div>
      <div className="stack">
        <section className="card" aria-labelledby="svc-title">
          <h2 id="svc-title">Serviço</h2>
          {s.loading && !s.data ? <LoadingBlock /> : null}
          {s.error ? <ErrorBlock message={s.error.message} stale={s.data !== undefined} onRetry={() => void s.reload()} /> : null}
          {s.data ? (
            <>
              <dl className="dl dl--wide">
                <dt>Execuções em simultâneo</dt><dd className="mono">{s.data.globalConcurrency}</dd>
                <dt>Retenção de logs</dt><dd className="mono">{s.data.logRetentionDays} dias</dd>
                <dt>Fuso horário</dt><dd>{s.data.tz}</dd>
                <dt>Porta</dt><dd className="mono">{s.data.port}</dd>
              </dl>
              <p className="muted small field-gap">Só de leitura: estes valores vêm das variáveis <code>HEYAUTO_GLOBAL_CONCURRENCY</code>, <code>HEYAUTO_LOG_RETENTION_DAYS</code>, <code>HEYAUTO_TZ</code> e <code>HEYAUTO_PORT</code> e mudam-se no arranque do serviço.</p>
            </>
          ) : null}
        </section>
        <Tokens notify={notify} />
      </div>
    </>
  );
}

function Tokens({ notify }: { notify: Notify }) {
  const t = usePoll<TokenInfo[]>(api.tokens);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<Set<Scope>>(new Set(['read']));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<(TokenInfo & { token: string }) | null>(null);
  const [revoking, setRevoking] = useState<TokenInfo | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    setError('');
    const n = name.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/.test(n)) { setError('O nome começa por letra ou número e só tem letras, números, espaços, ponto, hífen e sublinhado (até 64).'); return; }
    if (scopes.size === 0) { setError('Escolhe pelo menos um âmbito.'); return; }
    setBusy(true);
    try {
      const r = await api.createToken(n, SCOPE_LIST.filter((s) => scopes.has(s)));
      setCreated(r);
      setName('');
      setScopes(new Set(['read']));
      await t.reload();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Não foi possível criar o token.');
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (!revoking) return;
    setBusy(true);
    try {
      await api.revokeToken(revoking.id);
      notify(`Token “${revoking.name}” revogado.`, 'ok');
      setRevoking(null);
      await t.reload();
    } catch (err) {
      notify(err instanceof ApiRequestError ? err.message : 'Não foi possível revogar.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const toggle = (s: Scope) => setScopes((cur) => { const n = new Set(cur); if (n.has(s)) n.delete(s); else n.add(s); return n; });

  return (
    <section className="card" aria-labelledby="tok-title">
      <h2 id="tok-title">Tokens da API</h2>
      <p className="muted small field-gap">Para scripts, MCP e <code>curl</code>. O segredo só aparece uma vez, ao criar; depois só se vê o nome e os âmbitos.</p>

      {created ? (
        <div className="msg msg--ok secret" role="status">
          <p><strong>Token “{created.name}” criado.</strong> Copia-o agora: não volta a ser mostrado.</p>
          <label htmlFor="new-token" className="sr-only">Segredo do token</label>
          <input id="new-token" className="input input--code" readOnly value={created.token} onFocus={(e) => e.currentTarget.select()} />
          <p className="row">
            <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(created.token).then(() => notify('Token copiado.', 'ok'), () => notify('Não foi possível copiar: seleciona o texto e copia à mão.', 'error'))}>Copiar</button>
            <button type="button" className="btn btn--primary" onClick={() => setCreated(null)}>Já guardei, fechar</button>
          </p>
        </div>
      ) : null}

      <form onSubmit={(e) => void create(e)} className="token-form" noValidate>
        <div className="field">
          <label htmlFor="tok-name">Nome do token</label>
          <input id="tok-name" className="input" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} placeholder="ex.: claude-code" />
        </div>
        <fieldset className="fieldset">
          <legend>Âmbitos</legend>
          {SCOPE_LIST.map((s) => (
            <div key={s} className="field field--check">
              <input id={`scope-${s}`} type="checkbox" checked={scopes.has(s)} onChange={() => toggle(s)} />
              <label htmlFor={`scope-${s}`}><code>{s}</code> · {SCOPE_LABEL[s]}</label>
            </div>
          ))}
        </fieldset>
        {error ? <p className="msg msg--error" role="alert">{error}</p> : null}
        <button type="submit" className="btn btn--primary" disabled={busy}>Criar token</button>
      </form>

      <h3 className="h3-gap">Tokens existentes</h3>
      {t.loading && !t.data ? <LoadingBlock /> : null}
      {t.error ? <ErrorBlock message={t.error.message} stale={t.data !== undefined} onRetry={() => void t.reload()} /> : null}
      {t.data && t.data.length === 0 ? <p className="muted">Ainda não há tokens.</p> : null}
      {t.data && t.data.length > 0 ? (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Tokens da API</caption>
            <thead><tr><th scope="col">Nome</th><th scope="col">Âmbitos</th><th scope="col">Criado</th><th scope="col">Último uso</th><th scope="col">Estado</th><th scope="col"><span className="sr-only">Ações</span></th></tr></thead>
            <tbody>
              {t.data.map((k) => (
                <tr key={k.id}>
                  <td><strong>{k.name}</strong><br /><code className="muted small">{k.id}</code></td>
                  <td>{k.scopes.map((s) => <code key={s} className="scope">{s}</code>)}</td>
                  <td>{formatWhen(k.createdAt)}</td>
                  <td>{k.lastUsedAt ? formatWhen(k.lastUsedAt) : <span className="muted">Nunca</span>}</td>
                  <td>{k.revokedAt ? <Badge tone="danger">Revogado</Badge> : <Badge tone="ok">Ativo</Badge>}</td>
                  <td className="cell-actions">{k.revokedAt ? null : <button type="button" className="btn btn--quiet" aria-label={`Revogar o token ${k.name}`} onClick={() => setRevoking(k)}>Revogar</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <Dialog open={revoking !== null} onClose={() => setRevoking(null)} title="Revogar este token?" describedBy="revoke-desc">
        <p id="revoke-desc">“{revoking?.name}” deixa de funcionar de imediato. Não se desfaz: terias de criar outro.</p>
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={() => setRevoking(null)}>Manter</button>
          <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void revoke()}>Sim, revogar</button>
        </div>
      </Dialog>
    </section>
  );
}
