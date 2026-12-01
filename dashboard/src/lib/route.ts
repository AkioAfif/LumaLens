// Hash routes, so the built app works from any static host (no server-side rewrites needed):
//   #/                          projects
//   #/projects/<id>             bugs of a project
//   #/bugs/<id>                 one bug
//   #/compare/<idA>/<idB>       two bugs side by side

export type Route =
  | { name: 'projects' }
  | { name: 'project'; projectId: string }
  | { name: 'bug'; bugId: string }
  | { name: 'compare'; leftId: string; rightId: string };

const ID = '([0-9A-Za-z-]+)';

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '').replace(/\/+$/, '') || '/';
  let m = new RegExp(`^/projects/${ID}$`).exec(path);
  if (m?.[1]) return { name: 'project', projectId: m[1] };
  m = new RegExp(`^/bugs/${ID}$`).exec(path);
  if (m?.[1]) return { name: 'bug', bugId: m[1] };
  m = new RegExp(`^/compare/${ID}/${ID}$`).exec(path);
  if (m?.[1] && m[2]) return { name: 'compare', leftId: m[1], rightId: m[2] };
  return { name: 'projects' };
}

export function href(route: Route): string {
  switch (route.name) {
    case 'projects':
      return '#/';
    case 'project':
      return `#/projects/${route.projectId}`;
    case 'bug':
      return `#/bugs/${route.bugId}`;
    case 'compare':
      return `#/compare/${route.leftId}/${route.rightId}`;
  }
}
