/**
 * Small shared UI pieces: error display, async loading hook, form field,
 * dialog and error boundary. Kept dependency-free on purpose.
 */
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ERRORS } from '@np/shared';
import { ApiError } from './api';
import { useT } from './i18n';
import { reportClientError } from './logger';

/**
 * Shows an error with its catalogue code and request reference, so a user can
 * quote "NP-POL-0001, reference 7bf5…" to support. Never shows stack traces.
 */
export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t, locale } = useT();
  if (!error) return null;
  const fallbackDiag = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? `DIAG-UI-${crypto.randomUUID().slice(0, 8)}` : `DIAG-UI-${Date.now()}`;
  const e = error instanceof ApiError
    ? error
    : new ApiError('NP-CLIENT-0002', error instanceof Error && error.message ? `${ERRORS['NP-CLIENT-0002'][locale]} (${error.message})` : ERRORS['NP-CLIENT-0002'][locale], 0, undefined, undefined, fallbackDiag);
  return (
    <div className="error" role="alert" data-code={e.code}>
      <strong>{e.message}</strong>
      {e.guidance && <div className="small muted">{e.guidance}</div>}
      {e.fields && e.fields.length > 0 && (
        <ul>
          {e.fields.map((f, i) => (
            <li key={i}>
              {f.path ? `${f.path}: ` : ''}
              {f.message}
            </li>
          ))}
        </ul>
      )}
      <div className="error-ref">
        {e.code}
        {e.diagnosticId ? ` · Diagnostic ID: ${e.diagnosticId}` : e.requestId ? ` · ${t('errorRef')} ${e.requestId}` : ` · Diagnostic ID: ${fallbackDiag}`}
      </div>
      {onRetry && (
        <button type="button" className="secondary" onClick={onRetry}>
          {t('retry')}
        </button>
      )}
    </div>
  );
}

/** Loads data with `fn` whenever `deps` change. Ignores stale responses. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: unknown; loading: boolean; reload: () => void } {
  const [state, setState] = useState<{ data: T | undefined; error: unknown; loading: boolean }>({ data: undefined, error: undefined, loading: true });
  const seq = useRef(0);
  const run = useCallback(() => {
    const mine = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    fn().then(
      (data) => mine === seq.current && setState({ data, error: undefined, loading: false }),
      (error: unknown) => mine === seq.current && setState({ data: undefined, error, loading: false })
    );
    // `deps` is supplied by the caller (same contract as useEffect's dependency list).
  }, deps);
  useEffect(run, [run]);
  return { ...state, reload: run };
}

/**
 * Wraps a submit handler: tracks busy state and the last error, and prevents
 * double submission (each click waits for the previous one to finish).
 */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>): { run: (...args: A) => Promise<R | undefined>; busy: boolean; error: unknown; clear: () => void };
export function useAction(): { run: <R>(task: () => Promise<R>) => Promise<R | undefined>; busy: boolean; error: unknown; clear: () => void };
export function useAction<A extends unknown[], R>(fn?: (...args: A) => Promise<R>): { run: (...args: any[]) => Promise<R | undefined>; busy: boolean; error: unknown; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const inFlight = useRef(false);
  const run = async (...args: any[]) => {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      return fn ? await fn(...(args as A)) : await (args[0] as () => Promise<R>)();
    } catch (e) {
      setError(e);
      return undefined;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return { run, busy, error, clear: () => setError(undefined) };
}

/** Labelled input. */
export function Field(props: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      {props.children}
    </label>
  );
}

/** Modal dialog using the native <dialog> element (focus trap and Esc built in). */
export function Dialog({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}>
      <h2>{title}</h2>
      {open && children}
    </dialog>
  );
}

/** Catches render errors in a subtree, reports them, and shows a recoverable message with Technical Diagnostic ID. */
export class ErrorBoundary extends Component<{ children: ReactNode; fallback: (reset: () => void, info?: { message: string; diagnosticId: string }) => ReactNode }, { failed: boolean; errorMsg: string; diagnosticId: string }> {
  override state = { failed: false, errorMsg: '', diagnosticId: '' };
  static getDerivedStateFromError(error: Error) {
    const diagId = `DIAG-UI-${Date.now().toString(36).toUpperCase()}`;
    return { failed: true, errorMsg: error?.message || 'Unexpected UI error', diagnosticId: diagId };
  }
  override componentDidCatch(error: Error) {
    const diagId = this.state.diagnosticId || `DIAG-UI-${Date.now().toString(36).toUpperCase()}`;
    reportClientError('error', 'NP-CLIENT-0002', `[${diagId}] ${error.message}`, diagId, error.stack);
  }
  override render() {
    return this.state.failed
      ? this.props.fallback(() => this.setState({ failed: false, errorMsg: '', diagnosticId: '' }), { message: this.state.errorMsg, diagnosticId: this.state.diagnosticId })
      : this.props.children;
  }
}

/** Status pill. */
export function Pill({ tone, children }: { tone: 'ok' | 'off' | 'warn' | 'info'; children: ReactNode }) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}

/** Standard empty-state notice used across admin tables. */
export function Empty({ message }: { message: string }) {
  return <p className="muted">{message}</p>;
}

/**
 * A destructive action that asks once, inline, before it runs: the first click
 * turns the button into "Confirm" + "Cancel". Browser confirm() dialogs are
 * avoided on purpose (blocked in embedded views, and not translatable).
 */
export function ConfirmButton({ label, confirmLabel, message, busy, onConfirm, className = 'danger small' }: { label: string; confirmLabel?: string; message?: string; busy?: boolean; onConfirm: () => void; className?: string }) {
  const { t } = useT();
  const [asking, setAsking] = useState(false);
  const promptText = confirmLabel || message || 'Confirm';
  if (!asking)
    return (
      <button type="button" className={className} disabled={busy} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  return (
    <span className="confirm-inline" role="group" aria-label={promptText} title={promptText}>
      <button type="button" className={className} disabled={busy} onClick={() => { setAsking(false); onConfirm(); }}>
        {confirmLabel || 'Confirm'}
      </button>
      <button type="button" className="secondary small" onClick={() => setAsking(false)}>
        {t('cancel')}
      </button>
    </span>
  );
}
