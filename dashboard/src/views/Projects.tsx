import { useState, type FormEvent } from 'react';
import type { Api } from '../api';
import { ErrorBox, Field, KeyReveal, Loading } from '../components';
import { errorText, useAsync } from '../hooks';
import { timeAgo } from '../lib/bugs';
import { href } from '../lib/route';
import { ENGINES, type Engine } from '../types';

export function Projects({ api }: { api: Api }) {
  const projects = useAsync(() => api.listProjects(), [api]);
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<{ name: string; key: string; engine: Engine }>();

  return (
    <main>
      <div className="title-row">
        <h1>Projects</h1>
        {!creating && <button type="button" className="primary" onClick={() => setCreating(true)}>New project</button>}
      </div>

      {newKey && (
        <section className="card">
          <h2>Created “{newKey.name}”</h2>
          <KeyReveal projectKey={newKey.key} apiUrl={api.apiUrl} engine={newKey.engine} onDone={() => setNewKey(undefined)} />
        </section>
      )}

      {creating && (
        <CreateProject
          api={api}
          onCancel={() => setCreating(false)}
          onCreated={(name, key, engine) => {
            setCreating(false);
            setNewKey({ name, key, engine });
            projects.reload();
          }}
        />
      )}

      {projects.loading && !projects.data && <Loading what="Loading projects" />}
      {projects.error && <ErrorBox message={projects.error} onRetry={projects.reload} />}
      {projects.data && projects.data.items.length === 0 && (
        <p className="empty">No projects yet. Create one and the dashboard shows its key with the steps to add LumaLens to your game.</p>
      )}
      {projects.data && projects.data.items.length > 0 && (
        <table className="list">
          <thead>
            <tr>
              <th>Name</th>
              <th>Engine</th>
              <th className="num">Reports</th>
              <th>Last report</th>
              <th>Last build</th>
              <th>Key</th>
            </tr>
          </thead>
          <tbody>
            {projects.data.items.map((p) => (
              <tr key={p.id} className="clickable" onClick={() => { window.location.hash = href({ name: 'project', projectId: p.id }); }}>
                <td>
                  <a href={href({ name: 'project', projectId: p.id })}>{p.name}</a>
                  {p.description && <div className="muted small">{p.description}</div>}
                </td>
                <td>{p.engine}</td>
                <td className="num">{p.reportCount}</td>
                <td>{timeAgo(p.lastReportAt)}</td>
                <td>{p.lastBuildVersion ?? '—'}</td>
                <td><code>llk_…{p.keyHint}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}

function CreateProject({ api, onCancel, onCreated }: {
  api: Api;
  onCancel: () => void;
  onCreated: (name: string, key: string, engine: Engine) => void;
}) {
  const [name, setName] = useState('');
  const [engine, setEngine] = useState<Engine>('unity');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError('Give the project a name.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const res = await api.createProject({
        name: name.trim(),
        engine,
        ...(description.trim() ? { description: description.trim() } : {}),
      });
      onCreated(res.project.name, res.projectKey, res.project.engine);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={submit}>
      <h2>New project</h2>
      <div className="row">
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoFocus />
        </Field>
        <Field label="Engine">
          <select value={engine} onChange={(e) => setEngine(e.target.value as Engine)}>
            {ENGINES.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Description (optional)">
        <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
      </Field>
      {error && <ErrorBox message={error} />}
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Creating…' : 'Create'}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
