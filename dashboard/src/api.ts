// Typed client for the LumaLens API. One function per route; errors become ApiError with a
// message a person can act on. Only the admin key is used here: the dashboard is the developer's tool.
import type {
  Bug, BugChanges, BugFilters, DownloadTicket, Engine, FileKind, List, Project,
} from './types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** What a person should read for an API error code. */
export function describeError(status: number, code: string): string {
  if (status === 0) return 'Could not reach the API. Check the URL, your network, and that the Function URL has CORS.';
  if (status === 401) return 'The admin key was rejected. Check that it matches LUMALENS_ADMIN_KEY on the Lambda.';
  if (status === 403) return 'This key may not do that. The dashboard needs the admin key, not a project key.';
  if (status === 404) return 'Not found. It may have been deleted.';
  if (code === 'project_not_empty') return 'This project still has bug reports. Delete them first.';
  if (code === 'validation_failed') return 'The API rejected the input (validation failed).';
  if (status >= 500) return 'The API had an internal error. Check the Lambda logs in CloudWatch.';
  return `Request failed (HTTP ${status}${code ? `, ${code}` : ''}).`;
}

export interface ApiConfig {
  apiUrl: string;
  adminKey: string;
}

type Fetch = typeof fetch;

export function createApi(config: ApiConfig, fetchImpl: Fetch = (...args) => fetch(...args)) {
  const base = config.apiUrl.trim().replace(/\/+$/, '');

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { 'x-lumalens-admin-key': config.adminKey.trim() };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await fetchImpl(base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, 'network', describeError(0, 'network'));
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const code = (json as { error?: string } | undefined)?.error ?? '';
      throw new ApiError(res.status, code, describeError(res.status, code));
    }
    return json as T;
  }

  const enc = encodeURIComponent;

  return {
    listProjects: () => request<List<Project>>('GET', '/projects'),
    getProject: (id: string) => request<Project>('GET', `/projects/${enc(id)}`),
    createProject: (input: { name: string; engine: Engine; description?: string }) =>
      request<{ project: Project; projectKey: string }>('POST', '/projects', input),
    updateProject: (id: string, changes: { name?: string; description?: string }) =>
      request<Project>('PUT', `/projects/${enc(id)}`, changes),
    deleteProject: (id: string) => request<void>('DELETE', `/projects/${enc(id)}`),
    rotateKey: (id: string) => request<{ projectKey: string }>('POST', `/projects/${enc(id)}/key`),

    listBugs: (projectId: string, filters: BugFilters = {}) => {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(filters)) if (v) q.set(k, v);
      const qs = q.toString();
      return request<List<Bug>>('GET', `/projects/${enc(projectId)}/bugs${qs ? `?${qs}` : ''}`);
    },
    getBug: (id: string) => request<Bug>('GET', `/bugs/${enc(id)}`),
    updateBug: (id: string, changes: BugChanges) => request<Bug>('PUT', `/bugs/${enc(id)}`, changes),
    deleteBug: (id: string) => request<void>('DELETE', `/bugs/${enc(id)}`),

    download: (bugId: string, kind: FileKind) => request<DownloadTicket>('POST', '/downloads', { bugId, kind }),
  };
}

export type Api = ReturnType<typeof createApi>;
