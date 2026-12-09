import { useEffect, useRef, type ReactNode } from 'react';
import type { Tone } from '../format';

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  const cls = tone === 'neutral' ? 'badge' : `badge badge--${tone}`;
  return <span className={cls}>{children}</span>;
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch" disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="switch__track" aria-hidden="true"><span className="switch__thumb" /></span>
    </button>
  );
}

export function LoadingBlock({ label = 'A carregar…' }: { label?: string }) {
  return <div className="skeleton" role="status" aria-live="polite"><span className="sr-only">{label}</span></div>;
}

export function ErrorBlock({ message, onRetry, stale }: { message: string; onRetry: () => void; stale?: boolean }) {
  return (
    <div className="msg msg--error" role="alert">
      <p>{stale ? `Sem ligação, a mostrar dados antigos. ${message}` : message}</p>
      <p><button type="button" className="btn" onClick={onRetry}>Tentar de novo</button></p>
    </div>
  );
}

/** <dialog> nativo: foco preso, Esc fecha, o foco volta ao botão que o abriu. */
export function Dialog({ open, onClose, title, children, describedBy }: { open: boolean; onClose: () => void; title: string; children: ReactNode; describedBy?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="dialog-title" {...(describedBy ? { 'aria-describedby': describedBy } : {})} onClose={onClose}>
      {open ? (<><h2 id="dialog-title">{title}</h2>{children}</>) : null}
    </dialog>
  );
}
