import { useState, type FormEvent } from 'react';
import { createApi, type ApiConfig } from '../api';
import { ErrorBox, Field } from '../components';
import { errorText } from '../hooks';
import { normalizeApiUrl } from '../lib/session';

export function Connect({ initialUrl, onConnect }: { initialUrl: string; onConnect: (config: ApiConfig) => void }) {
  const [apiUrl, setApiUrl] = useState(initialUrl);
  const [adminKey, setAdminKey] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const url = normalizeApiUrl(apiUrl);
    if (!url) {
      setError('Enter the Function URL, starting with https://');
      return;
    }
    if (!adminKey.trim()) {
      setError('Enter the admin key.');
      return;
    }
    setBusy(true);
    setError(undefined);
    const config = { apiUrl: url, adminKey: adminKey.trim() };
    try {
      // GET /projects needs the admin key, so it checks both the URL and the key.
      await createApi(config).listProjects();
      onConnect(config);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="connect">
      <h1>LumaLens</h1>
      <p className="muted">Bug reports from your game's editor sessions and builds.</p>
      <form onSubmit={submit} className="card">
        <Field label="API URL (Lambda Function URL)">
          <input
            value={apiUrl}
            onChange={(e) => setApiUrl(e.target.value)}
            placeholder="https://abc123.lambda-url.us-east-1.on.aws"
            autoComplete="url"
            spellCheck={false}
          />
        </Field>
        <Field label="Admin key">
          <input
            type="password"
            value={adminKey}
            onChange={(e) => setAdminKey(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        {error && <ErrorBox message={error} />}
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
        <p className="muted small">
          The key stays in this browser tab only (session storage) and is cleared when the tab closes.
          Never use a project key here, and never put the admin key in a game build.
        </p>
      </form>
    </main>
  );
}
