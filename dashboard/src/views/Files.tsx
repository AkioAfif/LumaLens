import { useMemo, useState } from 'react';
import type { Api } from '../api';
import { ErrorBox, Loading } from '../components';
import { useAsync } from '../hooks';

/** Screenshot from a short-lived presigned URL. A failed image (URL expired) can be re-requested. */
export function Screenshot({ api, bugId, hasFile }: { api: Api; bugId: string; hasFile: boolean }) {
  const ticket = useAsync(() => (hasFile ? api.download(bugId, 'screenshot') : Promise.resolve(undefined)), [api, bugId, hasFile]);
  const [broken, setBroken] = useState(false);

  if (!hasFile) return <p className="empty small">No screenshot attached to this report.</p>;
  if (ticket.error) return <ErrorBox message={ticket.error} onRetry={ticket.reload} />;
  if (!ticket.data) return <Loading what="Loading screenshot" />;
  if (broken) {
    return <ErrorBox message="The screenshot didn't load (the link may have expired)." onRetry={() => { setBroken(false); ticket.reload(); }} />;
  }
  return (
    <a href={ticket.data.downloadUrl} target="_blank" rel="noreferrer noopener" title="Open full size">
      <img className="shot" src={ticket.data.downloadUrl} alt="Screenshot taken when the bug was reported" onError={() => setBroken(true)} />
    </a>
  );
}

/** The Player.log tail, as plain text (never HTML: it's data from the game), with line search. */
export function LogViewer({ api, bugId, hasFile }: { api: Api; bugId: string; hasFile: boolean }) {
  const log = useAsync(async () => {
    if (!hasFile) return undefined;
    const ticket = await api.download(bugId, 'log');
    let res: Response;
    try {
      res = await fetch(ticket.downloadUrl);
    } catch {
      throw new Error('Could not read the log from S3. The bucket\'s CORS rule must allow GET (infra/s3-bucket.yaml).');
    }
    if (!res.ok) throw new Error(`Could not read the log from S3 (HTTP ${res.status}).`);
    return { text: await res.text(), url: ticket.downloadUrl };
  }, [api, bugId, hasFile]);
  const [search, setSearch] = useState('');

  const lines = useMemo(() => {
    const all = log.data?.text.split(/\r?\n/) ?? [];
    const needle = search.trim().toLowerCase();
    return needle ? all.filter((l) => l.toLowerCase().includes(needle)) : all;
  }, [log.data, search]);

  if (!hasFile) return <p className="empty small">No log attached.</p>;
  if (log.error) return <ErrorBox message={log.error} onRetry={log.reload} />;
  if (!log.data) return <Loading what="Loading log" />;
  return (
    <div className="log">
      <div className="log-tools">
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter lines (e.g. Exception, [LumaLens])" />
        <span className="muted small">{lines.length} line{lines.length === 1 ? '' : 's'}</span>
        <a href={log.data.url} target="_blank" rel="noreferrer noopener">Open raw</a>
      </div>
      <pre className="log-text">{lines.join('\n')}</pre>
    </div>
  );
}
