import { useCallback, useEffect, useRef, useState } from 'react';
import { api, setUnauthorizedHandler } from './api';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { Automations } from './pages/Automations';
import { AutomationDetail } from './pages/AutomationDetail';
import { RunDetail } from './pages/RunDetail';
import { Queue } from './pages/Queue';
import { Settings } from './pages/Settings';
import { Audit } from './pages/Audit';
import { Secrets } from './pages/Secrets';
import { Link, NavContext, parseRoute, type Route } from './nav';

type Auth = 'checking' | 'in' | 'out';
type Toast = { text: string; tone: 'ok' | 'error' };

const NAV: { to: string; label: string; section: Route['name'][] }[] = [
  { to: '/', label: 'Dashboard', section: ['dashboard'] },
  { to: '/automations', label: 'Automações', section: ['automations', 'automation', 'run'] },
  { to: '/queue', label: 'Fila', section: ['queue'] },
  { to: '/secrets', label: 'Segredos', section: ['secrets'] },
  { to: '/settings', label: 'Definições', section: ['settings'] },
  { to: '/audit', label: 'Auditoria', section: ['audit'] },
];
const TITLES: Record<Route['name'], string> = {
  dashboard: 'Dashboard', automations: 'Automações', automation: 'Automação', run: 'Execução', queue: 'Fila', settings: 'Definições', secrets: 'Segredos', audit: 'Auditoria',
};

function applyTheme(t: 'light' | 'dark' | 'auto') {
  const root = document.documentElement;
  if (t === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', t);
}

export function App() {
  const [auth, setAuth] = useState<Auth>('checking');
  const [route, setRoute] = useState<Route>(() => parseRoute(location.pathname));
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const [theme, setTheme] = useState<'light' | 'dark' | 'auto'>(() => (localStorage.getItem('heyauto-theme') as 'light' | 'dark' | null) ?? 'auto');

  useEffect(() => { applyTheme(theme); }, [theme]);
  useEffect(() => {
    setUnauthorizedHandler(() => setAuth('out'));
    api.me().then(() => setAuth('in'), () => setAuth('out'));
    const onPop = () => setRoute(parseRoute(location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    document.title = auth === 'in' ? `${TITLES[route.name]} · HeyAutomation` : 'Entrar · HeyAutomation';
  }, [auth, route]);

  const notify = useCallback((text: string, tone: Toast['tone']) => {
    setToast({ text, tone });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  const navigate = useCallback((to: string) => {
    history.pushState(null, '', to);
    setRoute(parseRoute(to));
    window.scrollTo(0, 0);
    document.getElementById('main')?.focus({ preventScroll: true });
  }, []);

  function cycleTheme() {
    const next = theme === 'auto' ? 'dark' : theme === 'dark' ? 'light' : 'auto';
    setTheme(next);
    if (next === 'auto') localStorage.removeItem('heyauto-theme'); else localStorage.setItem('heyauto-theme', next);
  }

  if (auth === 'checking') return <p className="main muted" role="status">A carregar…</p>;
  if (auth === 'out') return <Login onLoggedIn={() => setAuth('in')} />;

  return (
    <NavContext.Provider value={navigate}>
      <a className="skip-link" href="#main">Saltar para o conteúdo</a>
      <header className="app-header">
        <div className="app-header__inner">
          <Link className="brand" to="/">
            <img src="/brand/symbol.svg" alt="" width="28" height="28" />
            <span>HeyAutomation</span>
          </Link>
          <nav className="nav" aria-label="Principal">
            {NAV.map((n) => (
              <a key={n.to} href={n.to} onClick={(e) => { if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); navigate(n.to); } }} {...(n.section.includes(route.name) ? { 'aria-current': 'page' as const } : {})}>{n.label}</a>
            ))}
          </nav>
          <div className="header-actions">
            <button type="button" onClick={cycleTheme} aria-label={`Tema: ${theme === 'auto' ? 'automático' : theme === 'dark' ? 'escuro' : 'claro'}. Clica para mudar`}>
              {theme === 'auto' ? 'Auto' : theme === 'dark' ? 'Escuro' : 'Claro'}
            </button>
            <button type="button" onClick={() => { api.logout().then(() => setAuth('out'), () => notify('Não foi possível terminar a sessão; pode continuar ativa.', 'error')); }}>Sair</button>
          </div>
        </div>
      </header>
      <main className="main" id="main" tabIndex={-1}>
        {route.name === 'dashboard' ? <Dashboard notify={notify} /> : null}
        {route.name === 'automations' ? <Automations notify={notify} /> : null}
        {route.name === 'automation' ? <AutomationDetail key={route.id} id={route.id} notify={notify} /> : null}
        {route.name === 'run' ? <RunDetail key={route.id} id={route.id} notify={notify} /> : null}
        {route.name === 'queue' ? <Queue notify={notify} /> : null}
        {route.name === 'settings' ? <Settings notify={notify} /> : null}
        {route.name === 'secrets' ? <Secrets notify={notify} /> : null}
        {route.name === 'audit' ? <Audit /> : null}
      </main>
      <div className="toast-region" aria-live="polite">
        {toast ? <p className={toast.tone === 'ok' ? 'msg msg--ok' : 'msg msg--error'} role={toast.tone === 'error' ? 'alert' : 'status'}>{toast.text}</p> : null}
      </div>
    </NavContext.Provider>
  );
}
