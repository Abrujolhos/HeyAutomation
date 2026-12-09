import { useState, type FormEvent } from 'react';
import { api, ApiRequestError } from '../api';

export function Login({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [user, setUser] = useState('admin');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.login(user.trim(), password);
      setPassword('');
      onLoggedIn();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 429) {
        setError(`Demasiadas tentativas falhadas. Tenta daqui a ${err.retryAfter ? Math.ceil(err.retryAfter / 60) : 'alguns'} min.`);
      } else if (err instanceof ApiRequestError && err.status === 401) {
        setError('Utilizador ou palavra-passe errados.');
      } else {
        setError(err instanceof ApiRequestError ? err.message : 'Não foi possível entrar.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login" id="main">
      <div className="login__logo">
        <img src="/brand/symbol.svg" alt="" width="48" height="48" />
        <div>
          <p className="eyebrow">Serviço local</p>
          <h1>HeyAutomation</h1>
        </div>
      </div>
      <form className="card" onSubmit={(e) => void submit(e)}>
        <h2>Entrar</h2>
        <div className="field">
          <label htmlFor="login-user">Utilizador</label>
          <input id="login-user" className="input" autoComplete="username" required value={user} onChange={(e) => setUser(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="login-pass">Palavra-passe</label>
          <input id="login-pass" className="input" type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error ? <p className="msg msg--error" role="alert">{error}</p> : null}
        <p><button type="submit" className="btn btn--primary" disabled={busy}>{busy ? 'A entrar…' : 'Entrar'}</button></p>
      </form>
      <p className="muted small">Só funciona neste computador (127.0.0.1).</p>
    </main>
  );
}
