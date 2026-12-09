import { useState, type FormEvent } from 'react';
import { api, ApiRequestError, type Dashboard } from '../api';
import { formatWhen } from '../format';
import { Dialog } from './ui';

type Mode = 'engage' | 'release' | null;

/** O ponto focal do Dashboard. Ligar exige motivo e confirmação; desligar exige confirmação (a sessão da UI tem o âmbito admin). */
export function KillSwitch({ state, onChanged, notify }: { state: Dashboard['killSwitch']; onChanged: () => void; notify: (text: string, tone: 'ok' | 'error') => void }) {
  const [mode, setMode] = useState<Mode>(null);
  const [reason, setReason] = useState('');
  const [step, setStep] = useState<1 | 2>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const close = () => { setMode(null); setReason(''); setStep(1); setError(''); };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === 'engage') {
      const text = reason.trim();
      if (!text) { setError('Indica o motivo: é obrigatório para ligar o kill switch.'); return; }
      if (step === 1) { setError(''); setStep(2); return; }
    }
    setBusy(true);
    setError('');
    try {
      if (mode === 'engage') await api.engageKillSwitch(reason.trim());
      else await api.releaseKillSwitch();
      notify(mode === 'engage' ? 'Kill switch ligado: tudo parado.' : 'Kill switch desligado: as automações voltam a correr.', 'ok');
      close();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Não foi possível concluir.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={state.engaged ? 'kill' : 'kill kill--idle'} aria-labelledby="kill-title">
      <div>
        <p className="eyebrow">Kill switch</p>
        <h2 id="kill-title" className="kill__title">{state.engaged ? 'LIGADO: nada corre' : 'Desligado: tudo normal'}</h2>
        {state.engaged ? (
          <p>Motivo: {state.reason ?? '—'}{state.at ? ` (desde ${formatWhen(state.at)})` : ''}</p>
        ) : (
          <p className="muted">Para tudo de imediato: cancela as execuções em fila e em curso e impede novas.</p>
        )}
      </div>
      {state.engaged
        ? <button type="button" className="btn btn--primary" onClick={() => setMode('release')}>Desligar kill switch</button>
        : <button type="button" className="btn btn--danger" onClick={() => setMode('engage')}>Ligar kill switch</button>}

      <Dialog open={mode !== null} onClose={close} title={mode === 'engage' ? 'Ligar o kill switch' : 'Desligar o kill switch'} describedBy="kill-dialog-desc">
        <form onSubmit={(e) => void submit(e)}>
          {mode === 'engage' ? (
            step === 1 ? (
              <>
                <p id="kill-dialog-desc" className="muted">Vai cancelar todas as execuções em fila e em curso e impedir novas. Escreve porquê (fica na auditoria).</p>
                <div className="field">
                  <label htmlFor="kill-reason">Motivo (obrigatório)</label>
                  <textarea id="kill-reason" className="input" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
                </div>
              </>
            ) : (
              <p id="kill-dialog-desc"><strong>Confirmas?</strong> Motivo: “{reason.trim()}”. As execuções em curso serão canceladas já.</p>
            )
          ) : (
            <p id="kill-dialog-desc">As automações voltam a poder correr (as que estavam em pausa continuam em pausa). Confirmas?</p>
          )}
          {error ? <p className="msg msg--error" role="alert">{error}</p> : null}
          <div className="dialog__actions">
            <button type="button" className="btn" onClick={close}>Cancelar</button>
            {mode === 'engage'
              ? <button type="submit" className="btn btn--danger" disabled={busy}>{step === 1 ? 'Continuar' : 'Sim, ligar kill switch'}</button>
              : <button type="submit" className="btn btn--primary" disabled={busy}>Sim, desligar</button>}
          </div>
        </form>
      </Dialog>
    </section>
  );
}
