import { useMemo, useState } from 'react';
import { createApi, type ApiConfig } from './api';
import { useRoute } from './hooks';
import { href } from './lib/route';
import { clearConnection, loadConnection, rememberedUrl, saveConnection } from './lib/session';
import { BugDetail } from './views/BugDetail';
import { Compare } from './views/Compare';
import { Connect } from './views/Connect';
import { ProjectBugs } from './views/ProjectBugs';
import { Projects } from './views/Projects';

export function App() {
  const [connection, setConnection] = useState<ApiConfig | null>(() => loadConnection(window.sessionStorage));
  const api = useMemo(() => (connection ? createApi(connection) : null), [connection]);
  const route = useRoute();

  if (!connection || !api) {
    return (
      <Connect
        initialUrl={rememberedUrl(window.localStorage)}
        onConnect={(config) => {
          saveConnection(window.sessionStorage, window.localStorage, config);
          setConnection(config);
        }}
      />
    );
  }

  return (
    <>
      <header className="topbar">
        <a className="brand" href={href({ name: 'projects' })}>LumaLens</a>
        <span className="muted small host" title={connection.apiUrl}>{new URL(connection.apiUrl).host}</span>
        <button
          type="button"
          className="link"
          onClick={() => {
            clearConnection(window.sessionStorage);
            setConnection(null);
            window.location.hash = href({ name: 'projects' });
          }}
        >
          Disconnect
        </button>
      </header>
      {route.name === 'projects' && <Projects api={api} />}
      {route.name === 'project' && <ProjectBugs api={api} projectId={route.projectId} />}
      {route.name === 'bug' && <BugDetail api={api} bugId={route.bugId} />}
      {route.name === 'compare' && <Compare api={api} leftId={route.leftId} rightId={route.rightId} />}
    </>
  );
}
