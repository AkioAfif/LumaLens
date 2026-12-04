import { useCallback, useEffect, useMemo, useState } from 'react';
import { createApi } from './api';
import { useRoute } from './hooks';
import { href } from './lib/route';
import { clearSession, loadSession, rememberedUrl, saveSession, type Session } from './lib/session';
import { Lumi } from './pixel';
import { Auth } from './views/Auth';
import { BugDetail } from './views/BugDetail';
import { Compare } from './views/Compare';
import { Landing } from './views/Landing';
import { ProjectBugs } from './views/ProjectBugs';
import { Projects } from './views/Projects';

export function App() {
  const [session, setSession] = useState<Session | null>(() => loadSession(window.sessionStorage));
  const route = useRoute();

  const signOut = useCallback(() => {
    clearSession(window.sessionStorage);
    setSession(null);
    window.location.hash = href({ name: 'login' });
  }, []);

  const api = useMemo(
    () => (session ? createApi({ apiUrl: session.apiUrl, token: session.token, onUnauthorized: signOut }) : null),
    [session, signOut],
  );

  // Signed in, the sign-in pages have nothing to show: go to the projects.
  const onAuthPage = route.name === 'login' || route.name === 'register';
  useEffect(() => {
    if (session && onAuthPage) window.location.hash = href({ name: 'projects' });
  }, [session, onAuthPage]);

  if (!session || !api) {
    if (route.name === 'home') return <Landing />;
    return (
      <Auth
        key={route.name}
        mode={route.name === 'register' ? 'register' : 'login'}
        initialUrl={rememberedUrl(window.localStorage)}
        onSignedIn={(s) => {
          saveSession(window.sessionStorage, window.localStorage, s);
          setSession(s);
          if (onAuthPage) window.location.hash = href({ name: 'projects' });
        }}
      />
    );
  }

  return (
    <>
      <header className="topbar">
        <a className="brand" href={href({ name: 'projects' })}>
          <Lumi scale={2} className="brand-lumi" />
          LumaLens
        </a>
        <span className="muted small host" title={session.apiUrl}>{new URL(session.apiUrl).host}</span>
        <span className="user" title={session.user.email}>{session.user.name}</span>
        <button type="button" className="link" onClick={signOut}>Log out</button>
      </header>
      {(route.name === 'projects' || route.name === 'home' || onAuthPage) && <Projects api={api} />}
      {route.name === 'project' && <ProjectBugs api={api} projectId={route.projectId} />}
      {route.name === 'bug' && <BugDetail api={api} bugId={route.bugId} />}
      {route.name === 'compare' && <Compare api={api} leftId={route.leftId} rightId={route.rightId} />}
    </>
  );
}
