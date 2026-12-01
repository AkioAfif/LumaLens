import { useState } from 'react';
import type { Api } from '../api';
import { ConfirmButton, ContextBadge, ErrorBox, Field, Loading, SeverityBadge, StatusBadge } from '../components';
import { errorText, useAsync } from '../hooks';
import { findCounterpart, showValue, timeAgo } from '../lib/bugs';
import { href } from '../lib/route';
import { SEVERITIES, STATUSES, type Bug, type Severity, type Status } from '../types';
import { LogViewer, Screenshot } from './Files';

export function BugDetail({ api, bugId }: { api: Api; bugId: string }) {
  const bug = useAsync(() => api.getBug(bugId), [api, bugId]);
  const projectId = bug.data?.projectId;
  const project = useAsync(() => (projectId ? api.getProject(projectId) : Promise.resolve(undefined)), [api, projectId]);
  const siblings = useAsync(() => (projectId ? api.listBugs(projectId) : Promise.resolve(undefined)), [api, projectId]);

  if (bug.error) return <main><ErrorBox message={bug.error} onRetry={bug.reload} /></main>;
  if (!bug.data) return <main><Loading what="Loading bug report" /></main>;
  const b = bug.data;
  const counterpart = siblings.data ? findCounterpart(b, siblings.data.items) : undefined;

  return (
    <main>
      <nav className="crumbs">
        <a href={href({ name: 'projects' })}>Projects</a> ›{' '}
        <a href={href({ name: 'project', projectId: b.projectId })}>{project.data?.name ?? 'Project'}</a> › {b.title}
      </nav>

      <section className="card">
        <div className="title-row">
          <h1>{b.title}</h1>
          <div className="badges">
            <SeverityBadge severity={b.severity} /> <StatusBadge status={b.status} /> <ContextBadge runContext={b.runContext} />
          </div>
        </div>
        <p className="meta">
          {b.platform} · build {b.buildVersion} · {b.engine} · {b.source}
          {b.scene ? ` · scene ${b.scene}` : ''}
          {b.posX !== undefined ? ` · at (${[b.posX, b.posY, b.posZ].filter((v) => v !== undefined).join(', ')}) ${b.coordSpace ?? ''}` : ''}
          {' · '}<span title={b.createdAt}>reported {timeAgo(b.createdAt)}</span>
        </p>
        <Triage api={api} bug={b} onChanged={bug.reload} />
        <div className="compare-link">
          {counterpart ? (
            <a className="button" href={href({ name: 'compare', leftId: editorOf(b, counterpart).id, rightId: buildOf(b, counterpart).id })}>
              Compare with the {counterpart.runContext} report ▸
            </a>
          ) : (
            siblings.data && <span className="muted small">No {b.runContext === 'editor' ? 'build' : 'editor'} report with this title to compare with yet.</span>
          )}
        </div>
      </section>

      <div className="grid">
        <section className="card">
          <h2>Screenshot</h2>
          <Screenshot api={api} bugId={b.id} hasFile={Boolean(b.screenshotKey)} />
        </section>
        <section className="card">
          <h2>Environment</h2>
          <EnvTable env={b.envSnapshot} />
        </section>
      </div>

      <section className="card">
        <h2>Description</h2>
        {b.description ? <pre className="description">{b.description}</pre> : <p className="empty small">No description.</p>}
      </section>

      <section className="card">
        <h2>Player.log (last 100 KB)</h2>
        <LogViewer api={api} bugId={b.id} hasFile={Boolean(b.logKey)} />
      </section>
    </main>
  );
}

const editorOf = (a: Bug, b: Bug) => (a.runContext === 'editor' ? a : b);
const buildOf = (a: Bug, b: Bug) => (a.runContext === 'editor' ? b : a);

function EnvTable({ env }: { env?: Record<string, unknown> }) {
  const keys = Object.keys(env ?? {}).sort();
  if (!env || keys.length === 0) return <p className="empty small">No environment snapshot.</p>;
  return (
    <table className="kv">
      <tbody>
        {keys.map((k) => (
          <tr key={k}><th>{k}</th><td>{showValue(env[k])}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

function Triage({ api, bug, onChanged }: { api: Api; bug: Bug; onChanged: () => void }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function change(changes: { status?: Status; severity?: Severity }) {
    setBusy(true);
    setError(undefined);
    try {
      await api.updateBug(bug.id, changes);
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    try {
      await api.deleteBug(bug.id);
      window.location.hash = href({ name: 'project', projectId: bug.projectId });
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="triage">
      <Field label="Status">
        <select value={bug.status} disabled={busy} onChange={(e) => change({ status: e.target.value as Status })}>
          {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </select>
      </Field>
      <Field label="Severity">
        <select value={bug.severity} disabled={busy} onChange={(e) => change({ severity: e.target.value as Severity })}>
          {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </Field>
      <ConfirmButton label="Delete report" confirmLabel="Really delete?" danger onConfirm={remove} disabled={busy} />
      {error && <ErrorBox message={error} />}
    </div>
  );
}
