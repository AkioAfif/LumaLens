import { useState, type ReactNode } from 'react';
import type { Engine, RunContext, Severity, Status } from './types';

/** Where Unity's Package Manager installs the client from (Install package from git URL). */
export const UNITY_PACKAGE_URL = 'https://github.com/AkioAfif/LumaLens.git?path=unity-client';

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
export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => setCopied(true), () => setCopied(false));
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function CopyRow({ text, className }: { text: string; className?: string }) {
  return (
    <div className="key-row">
      <code className={className}>{text}</code>
      <CopyButton text={text} />
    </div>
  );
}

/** Shows a new project key once, with the steps to put it in the game. */
export function KeyReveal({ projectKey, apiUrl, engine, onDone }: {
  projectKey: string;
  apiUrl: string;
  engine: Engine;
  onDone: () => void;
}) {
  return (
    <div className="key-reveal" role="status">
      <p><strong>Project key</strong>: shown only this once. Copy it now.</p>
      <CopyRow text={projectKey} className="key" />
      <SetupGuide apiUrl={apiUrl} engine={engine} />
      <button type="button" className="link" onClick={onDone}>I've saved it, hide the key</button>
    </div>
  );
}

/** How to connect a game to this project. The dashboard can't change the game's files, so these are steps to do in the engine. */
export function SetupGuide({ apiUrl, engine }: { apiUrl: string; engine: Engine }) {
  if (engine === 'unity') {
    return (
      <div className="setup">
        <h3>Add LumaLens to your game</h3>
        <p className="muted small">Once per game. Creating a project here only makes the key; the package goes into the Unity project.</p>
        <ol>
          <li>
            In Unity: <strong>Window → Package Manager → + → Install package from git URL</strong>, and paste:
            <CopyRow text={UNITY_PACKAGE_URL} />
          </li>
          <li>
            In a <code>Resources</code> folder under <code>Assets</code>: <strong>Create → LumaLens → Config</strong>, named <code>LumaLensConfig</code>.
          </li>
          <li>
            In its Inspector, set <strong>Api Url</strong> to
            <CopyRow text={apiUrl} />
            and <strong>Api Key</strong> to the project key above.
          </li>
          <li>Press Play. The Console shows <code>[LumaLens] Sent "…" (201)</code> for each report, and the reports appear in this project.</li>
        </ol>
        <p className="muted small">Don't commit <code>LumaLensConfig</code> with the key in it. The key can only send reports to this project; if it leaks, rotate it on the project page.</p>
      </div>
    );
  }
  if (engine === 'web') {
    return (
      <div className="setup">
        <h3>Add LumaLens to your web build</h3>
        <ol>
          <li>Copy <code>webgl-snippet/WebGLTemplates/LumaLens</code> from the LumaLens repo into your Unity project's <code>Assets/WebGLTemplates</code> and pick it in Player Settings, or load the script on your own page.</li>
          <li>
            Set the API URL to
            <CopyRow text={apiUrl} />
            and the project key to the key above.
          </li>
        </ol>
      </div>
    );
  }
  return (
    <div className="setup">
      <h3>Send reports from your game</h3>
      <p className="small">
        There's no {engine} package yet. Send <code>POST /bugs</code> with the header <code>x-lumalens-key</code> set to the key above, to:
      </p>
      <CopyRow text={apiUrl} />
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
