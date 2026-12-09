import { useRef, useState, type FormEvent } from 'react';
import { api, ApiRequestError, type SecretInfo } from '../api';
import { usePoll } from '../hooks';
import { Badge, Dialog, ErrorBlock, LoadingBlock } from '../components/ui';

type Notify = (text: string, tone: 'ok' | 'error') => void;
const NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** Nunca mostra valores: só nomes e estado. O valor escreve-se num campo de palavra-passe e limpa-se logo a seguir ao envio. */
export function Secrets({ notify }: { notify: Notify }) {
  const list = usePoll<SecretInfo[]>(api.secrets);
  const [target, setTarget] = useState<{ name: string; fixed: boolean } | null>(null);
  const [deleting, setDeleting] = useState<SecretInfo | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const valueRef = useRef<HTMLInputElement>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError('');
    const n = (target?.fixed ? target.name : name).trim();
    const v = valueRef.current?.value ?? '';
    if (!NAME_RE.test(n) || n.includes('..') || n.startsWith('.') || n.endsWith('.')) { setError('O nome tem 1 a 64 letras, números, ponto, hífen ou sublinhado, sem “..” nem ponto no início ou no fim.'); return; }
    if (v === '') { setError('Escreve o valor do segredo.'); return; }
    setBusy(true);
    try {
      await api.setSecret(n, v);
      notify(`Segredo “${n.toLowerCase()}” guardado.`, 'ok');
      setTarget(null);
      setName('');
      await list.reload();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Não foi possível guardar o segredo.');
    } finally {
      if (valueRef.current) valueRef.current.value = '';
      setBusy(false);
    }
  }

  async function remove() {
    if (!deleting) return;
    setBusy(true);
    try {
      await api.deleteSecret(deleting.name);
      notify(`Segredo “${deleting.name}” apagado.`, 'ok');
      setDeleting(null);
      await list.reload();
    } catch (err) {
      notify(err instanceof ApiRequestError ? err.message : 'Não foi possível apagar o segredo.', 'error');
    } finally {
      setBusy(false);
    }
  }

  const open = (n: string, fixed: boolean) => { setError(''); setTarget({ name: n, fixed }); };
  const close = () => { if (valueRef.current) valueRef.current.value = ''; setError(''); setTarget(null); };

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">Cofre local</p>
          <h1>Segredos</h1>
        </div>
        <button type="button" className="btn btn--primary" onClick={() => { setName(''); open('', false); }}>Novo segredo</button>
      </div>
      <p className="muted small field-gap">Guardados cifrados para o teu utilizador do Windows. Os valores nunca são mostrados nem devolvidos pela API: só dá para definir um novo valor ou apagar. Um manifesto usa-os com <code>secrets: {'{ NOME: "wincred:nome" }'}</code> e o script recebe-os como variável de ambiente.</p>
      {list.loading && !list.data ? <LoadingBlock /> : null}
      {list.error ? <ErrorBlock message={list.error.message} stale={list.data !== undefined} onRetry={() => void list.reload()} /> : null}
      {list.data && list.data.length === 0 ? <div className="empty"><p><strong>Ainda não há segredos.</strong></p><p>Carrega em “Novo segredo” ou usa <code>heyauto secret set &lt;nome&gt;</code>.</p></div> : null}
      {list.data && list.data.length > 0 ? (
        <div className="card table-wrap">
          <table className="table">
            <caption className="sr-only">Segredos do cofre local</caption>
            <thead><tr><th scope="col">Nome</th><th scope="col">Estado</th><th scope="col">Usado por</th><th scope="col"><span className="sr-only">Ações</span></th></tr></thead>
            <tbody>
              {list.data.map((s) => (
                <tr key={s.name}>
                  <td><code>{s.name}</code></td>
                  <td>{s.exists ? <Badge tone="ok">Definido</Badge> : <Badge tone="warn">Em falta</Badge>}</td>
                  <td>{s.usedBy.length ? s.usedBy.map((id) => <code key={id} className="scope">{id}</code>) : <span className="muted">Nenhuma automação</span>}</td>
                  <td className="cell-actions">
                    <button type="button" className="btn" aria-label={`${s.exists ? 'Mudar o valor de' : 'Definir'} ${s.name}`} onClick={() => open(s.name, true)}>{s.exists ? 'Mudar valor' : 'Definir'}</button>
                    {s.exists ? <button type="button" className="btn btn--quiet" aria-label={`Apagar ${s.name}`} onClick={() => setDeleting(s)}>Apagar</button> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <Dialog open={target !== null} onClose={close} title={target?.fixed ? `Valor de “${target.name}”` : 'Novo segredo'} describedBy="secret-desc">
        <form onSubmit={(e) => void save(e)} noValidate autoComplete="off">
          <p id="secret-desc" className="muted small">O valor é cifrado e nunca volta a ser mostrado. Se já existir, é substituído.</p>
          {target && !target.fixed ? (
            <div className="field">
              <label htmlFor="secret-name">Nome</label>
              <input id="secret-name" className="input" value={name} maxLength={64} autoComplete="off" onChange={(e) => setName(e.target.value)} placeholder="ex.: openai-key" />
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="secret-value">Valor</label>
            <input id="secret-value" ref={valueRef} className="input input--code" type="password" autoComplete="new-password" spellCheck={false} maxLength={16384} />
          </div>
          {error ? <p className="msg msg--error" role="alert">{error}</p> : null}
          <div className="dialog__actions">
            <button type="button" className="btn" onClick={close}>Cancelar</button>
            <button type="submit" className="btn btn--primary" disabled={busy}>Guardar</button>
          </div>
        </form>
      </Dialog>

      <Dialog open={deleting !== null} onClose={() => setDeleting(null)} title="Apagar este segredo?" describedBy="secret-del-desc">
        <p id="secret-del-desc">“{deleting?.name}” deixa de existir. As automações que o usam falham até o definires de novo.</p>
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={() => setDeleting(null)}>Manter</button>
          <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void remove()}>Sim, apagar</button>
        </div>
      </Dialog>
    </>
  );
}
