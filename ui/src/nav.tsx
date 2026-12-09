import { createContext, useContext, type MouseEvent, type ReactNode } from 'react';

// Navegação da SPA sem biblioteca: pushState + popstate. O servidor devolve index.html para qualquer caminho sem extensão.

export type Route =
  | { name: 'dashboard' }
  | { name: 'automations' }
  | { name: 'automation'; id: string }
  | { name: 'run'; id: string }
  | { name: 'queue' }
  | { name: 'settings' }
  | { name: 'secrets' }
  | { name: 'audit' };

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function parseRoute(pathname: string): Route {
  const parts = pathname.split('/').filter(Boolean);
  const [a, b] = parts;
  if (parts.length === 0) return { name: 'dashboard' };
  if (a === 'automations' && parts.length === 1) return { name: 'automations' };
  if (a === 'automations' && parts.length === 2 && b && ID.test(b)) return { name: 'automation', id: b };
  if (a === 'runs' && parts.length === 2 && b && ID.test(b)) return { name: 'run', id: b };
  if (a === 'queue' && parts.length === 1) return { name: 'queue' };
  if (a === 'settings' && parts.length === 1) return { name: 'settings' };
  if (a === 'secrets' && parts.length === 1) return { name: 'secrets' };
  if (a === 'audit' && parts.length === 1) return { name: 'audit' };
  return { name: 'dashboard' };
}

export const NavContext = createContext<(to: string) => void>(() => {});
export const useNavigate = () => useContext(NavContext);

export function Link({ to, children, className, ...rest }: { to: string; children: ReactNode; className?: string; 'aria-label'?: string }) {
  const navigate = useNavigate();
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={onClick} {...(className ? { className } : {})} {...rest}>{children}</a>;
}
