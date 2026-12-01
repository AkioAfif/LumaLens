import { useMemo, useState } from 'react';
import type { Api } from '../api';
import { ContextBadge, ErrorBox, Loading, SeverityBadge } from '../components';
import { useAsync } from '../hooks';
import { diffEnv, showValue, timeAgo } from '../lib/bugs';
import { href } from '../lib/route';
import type { Bug } from '../types';
import { Screenshot } from './Files';

/** Two reports side by side: the environment differences first, then the screenshots. */
export function Compare({ api, leftId, rightId }: { api: Api; leftId: string; rightId: string }) {
  const pair = useAsync(() => Promise.all([api.getBug(leftId), api.getBug(rightId)]), [api, leftId, rightId]);
  const projectId = pair.data?.[0].projectId;
  const project = useAsync(() => (projectId ? api.getProject(projectId) : Promise.resolve(undefined)), [api, projectId]);
  const [onlyDiffs, setOnlyDiffs] = useState(false);
  const rows = useMemo(() => (pair.data ? diffEnv(pair.data[0].envSnapshot, pair.data[1].envSnapshot) : []), [pair.data]);

  if (pair.error) return <main><ErrorBox message={pair.error} onRetry={pair.reload} /></main>;
  if (!pair.data) return <main><Loading what="Loading both reports" /></main>;
  const [left, right] = pair.data;
  const diffCount = rows.filter((r) => r.differs).length;
  const shown = onlyDiffs ? rows.filter((r) => r.differs) : rows;

  return (
    <main>
      <nav className="crumbs">
        <a href={href({ name: 'projects' })}>Projects</a> ›{' '}
        <a href={href({ name: 'project', projectId: left.projectId })}>{project.data?.name ?? 'Project'}</a> › Compare
      </nav>
      <h1>Compare reports</h1>
      <p className="muted">
        What differs between the two runs is the first place to look for a bug that only shows up in one of them.
      </p>

      <div className="grid">
        <ReportCard bug={left} />
        <ReportCard bug={right} />
      </div>

      <section className="card">
        <div className="title-row">
          <h2>Environment: {diffCount} difference{diffCount === 1 ? '' : 's'}</h2>
          <label className="check">
            <input type="checkbox" checked={onlyDiffs} onChange={(e) => setOnlyDiffs(e.target.checked)} /> only differences
          </label>
        </div>
        {rows.length === 0 ? (
          <p className="empty small">Neither report has an environment snapshot.</p>
        ) : (
          <table className="diff">
            <thead>
              <tr>
                <th>Setting</th>
                <th><ContextBadge runContext={left.runContext} /> {left.platform}</th>
                <th><ContextBadge runContext={right.runContext} /> {right.platform}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} className={r.differs ? 'differs' : undefined}>
                  <th>{r.key}</th>
                  <td>{showValue(r.left)}</td>
                  <td>{showValue(r.right)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <div className="grid">
        <section className="card">
          <h2>Screenshot: {left.runContext}</h2>
          <Screenshot api={api} bugId={left.id} hasFile={Boolean(left.screenshotKey)} />
        </section>
        <section className="card">
          <h2>Screenshot: {right.runContext}</h2>
          <Screenshot api={api} bugId={right.id} hasFile={Boolean(right.screenshotKey)} />
        </section>
      </div>
    </main>
  );
}

function ReportCard({ bug }: { bug: Bug }) {
  return (
    <section className="card">
      <div className="badges"><SeverityBadge severity={bug.severity} /> <ContextBadge runContext={bug.runContext} /></div>
      <h2><a href={href({ name: 'bug', bugId: bug.id })}>{bug.title}</a></h2>
      <p className="meta">{bug.platform} · build {bug.buildVersion} · {timeAgo(bug.createdAt)}</p>
    </section>
  );
}
