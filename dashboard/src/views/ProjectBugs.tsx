import { useMemo, useState, type FormEvent } from 'react';
import type { Api } from '../api';
import {
  ConfirmButton, ContextBadge, ErrorBox, Field, KeyReveal, Loading, SeverityBadge, StatusBadge,
} from '../components';
import { errorText, useAsync } from '../hooks';
import {
  buildVersions, filterBugs, sortBugs, summarize, timeAgo, type ClientFilters, type SortKey,
} from '../lib/bugs';
import { href } from '../lib/route';
import { SEVERITIES, STATUSES, type BugFilters, type Project, type RunContext, type Severity, type Status } from '../types';

export function ProjectBugs({ api, projectId }: { api: Api; projectId: string }) {
  const project = useAsync(() => api.getProject(projectId), [api, projectId]);
  const [server, setServer] = useState<BugFilters>({});
  const bugs = useAsync(() => api.listBugs(projectId, server), [api, projectId, server.status, server.buildVersion, server.runContext]);
  // All builds for the version dropdown, independent of the build filter itself.
  const allBugs = useAsync(() => api.listBugs(projectId), [api, projectId]);
  const [client, setClient] = useState<ClientFilters>({});
  const [sort, setSort] = useState<SortKey>('newest');

  const shown = useMemo(() => sortBugs(filterBugs(bugs.data?.items ?? [], client), sort), [bugs.data, client, sort]);
  const summary = useMemo(() => summarize(shown), [shown]);
  const versions = useMemo(() => buildVersions(allBugs.data?.items ?? []), [allBugs.data]);

  if (project.error) return <main><ErrorBox message={project.error} onRetry={project.reload} /></main>;
  if (!project.data) return <main><Loading what="Loading project" /></main>;

  return (
    <main>
      <nav className="crumbs"><a href={href({ name: 'projects' })}>Projects</a> › {project.data.name}</nav>
      <ProjectHeader api={api} project={project.data} onChanged={project.reload} />

      <section className="filters" aria-label="Filters">
        <Field label="Status">
          <select value={server.status ?? ''} onChange={(e) => setServer({ ...server, status: (e.target.value || undefined) as Status | undefined })}>
            <option value="">all</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
          </select>
        </Field>
        <Field label="Build">
          <select value={server.buildVersion ?? ''} onChange={(e) => setServer({ ...server, buildVersion: e.target.value || undefined })}>
            <option value="">all</option>
            {versions.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </Field>
        <Field label="Run context">
          <select value={server.runContext ?? ''} onChange={(e) => setServer({ ...server, runContext: (e.target.value || undefined) as RunContext | undefined })}>
            <option value="">all</option>
            <option value="editor">editor</option>
            <option value="build">build</option>
          </select>
        </Field>
        <Field label="Severity">
          <select value={client.severity ?? ''} onChange={(e) => setClient({ ...client, severity: (e.target.value || undefined) as Severity | undefined })}>
            <option value="">all</option>
            {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </Field>
        <Field label="Sort">
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            <option value="newest">newest</option>
            <option value="oldest">oldest</option>
            <option value="severity">severity</option>
          </select>
        </Field>
        <Field label="Search">
          <input
            type="search"
            value={client.search ?? ''}
            onChange={(e) => setClient({ ...client, search: e.target.value })}
            placeholder="title, description, scene, build"
          />
        </Field>
      </section>

      {bugs.data && (
        <p className="summary" aria-label="Summary">
          <strong>{summary.total}</strong> shown ·{' '}
          {SEVERITIES.filter((s) => summary.bySeverity[s] > 0).map((s) => `${summary.bySeverity[s]} ${s}`).join(', ') || 'none'} ·{' '}
          {summary.byStatus.open} open · {summary.byRunContext.editor} editor / {summary.byRunContext.build} build
          {bugs.data.count >= 500 && <span className="warn"> · the API returns at most 500 reports; narrow the filters</span>}
        </p>
      )}

      {bugs.loading && !bugs.data && <Loading what="Loading bug reports" />}
      {bugs.error && <ErrorBox message={bugs.error} onRetry={bugs.reload} />}
      {bugs.data && shown.length === 0 && (
        <p className="empty">
          {bugs.data.items.length === 0
            ? 'No bug reports yet. Send one from the game with this project\'s key.'
            : 'No reports match these filters.'}
        </p>
      )}
      {shown.length > 0 && (
        <table className="list">
          <thead>
            <tr>
              <th>Severity</th>
              <th>Title</th>
              <th>Status</th>
              <th>Context</th>
              <th>Platform</th>
              <th>Build</th>
              <th>Files</th>
              <th>Reported</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((b) => (
              <tr key={b.id} className="clickable" onClick={() => { window.location.hash = href({ name: 'bug', bugId: b.id }); }}>
                <td><SeverityBadge severity={b.severity} /></td>
                <td>
                  <a href={href({ name: 'bug', bugId: b.id })}>{b.title}</a>
                  <div className="muted small">{b.source}{b.scene ? ` · ${b.scene}` : ''}</div>
                </td>
                <td><StatusBadge status={b.status} /></td>
                <td><ContextBadge runContext={b.runContext} /></td>
                <td>{b.platform}</td>
                <td>{b.buildVersion}</td>
                <td className="files">{b.screenshotKey ? '🖼' : ''}{b.logKey ? '📄' : ''}</td>
                <td title={b.createdAt}>{timeAgo(b.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}

function ProjectHeader({ api, project, onChanged }: { api: Api; project: Project; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [newKey, setNewKey] = useState<string>();
  const [error, setError] = useState<string>();

  async function rotate() {
    setError(undefined);
    try {
      const res = await api.rotateKey(project.id);
      setNewKey(res.projectKey);
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function remove() {
    setError(undefined);
    try {
      await api.deleteProject(project.id);
      window.location.hash = href({ name: 'projects' });
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <section className="card project-head">
      {editing ? (
        <EditProject api={api} project={project} onDone={() => { setEditing(false); onChanged(); }} />
      ) : (
        <>
          <div className="title-row">
            <div>
              <h1>{project.name}</h1>
              {project.description && <p className="muted">{project.description}</p>}
            </div>
            <div className="actions">
              <button type="button" onClick={() => setEditing(true)}>Edit</button>
              <ConfirmButton label="Rotate key" confirmLabel="Old key stops working. Rotate?" onConfirm={rotate} />
              <ConfirmButton label="Delete" confirmLabel="Really delete?" danger onConfirm={remove} />
            </div>
          </div>
          <p className="meta">
            {project.engine} · {project.reportCount} reports · last {timeAgo(project.lastReportAt)}
            {project.lastBuildVersion ? ` (build ${project.lastBuildVersion})` : ''} · key <code>llk_…{project.keyHint}</code>
          </p>
        </>
      )}
      {newKey && <KeyReveal projectKey={newKey} apiUrl={api.apiUrl} engine={project.engine} onDone={() => setNewKey(undefined)} />}
      {error && <ErrorBox message={error} />}
    </section>
  );
}

function EditProject({ api, project, onDone }: { api: Api; project: Project; onDone: () => void }) {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? '');
  const [error, setError] = useState<string>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError('The name can\'t be empty.');
      return;
    }
    try {
      await api.updateProject(project.id, { name: name.trim(), description: description.trim() });
      onDone();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <form onSubmit={submit}>
      <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></Field>
      <Field label="Description"><input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></Field>
      {error && <ErrorBox message={error} />}
      <div className="actions">
        <button type="submit" className="primary">Save</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}
