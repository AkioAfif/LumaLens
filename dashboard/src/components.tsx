import { useState, type ReactNode } from 'react';
import type { RunContext, Severity, Status } from './types';

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <span className={`badge sev-${severity}`}>{severity}</span>;
}

export function StatusBadge({ status }: { status: Status }) {
  return <span className={`badge status-${status}`}>{status.replace('_', ' ')}</span>;
}

export function ContextBadge({ runContext }: { runContext: RunContext }) {
  return <span className={`badge ctx-${runContext}`}>{runContext}</span>;
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error" role="alert">
      <span>{message}</span>
      {onRetry && <button type="button" className="link" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Loading({ what = 'Loading' }: { what?: string }) {
  return <p className="muted" aria-live="polite">{what}…</p>;
}

/**
 * A button that asks for a second click instead of a browser confirm() dialog.
 * The first click arms it for a few seconds.
 */
export function ConfirmButton({
  label, confirmLabel, onConfirm, danger = false, disabled = false,
}: {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      className={danger ? 'danger' : undefined}
      disabled={disabled}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else {
          setArmed(true);
          window.setTimeout(() => setArmed(false), 4000);
        }
      }}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}

/** Shows a project key once, with copy, and says it won't be shown again. */
export function KeyReveal({ projectKey, onDone }: { projectKey: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="key-reveal" role="status">
      <p><strong>Project key</strong>: shown only this once. Paste it into the game's LumaLensConfig (Api Key) or the WebGL template now.</p>
      <div className="key-row">
        <code className="key">{projectKey}</code>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(projectKey).then(() => setCopied(true), () => setCopied(false));
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <button type="button" className="link" onClick={onDone}>I've saved it, hide the key</button>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
