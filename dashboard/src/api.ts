// Typed client for the LumaLens API. One function per route; errors become ApiError with a
// message a person can act on. The dashboard signs in with an account (POST /auth/login) and sends
// the session token as `Authorization: Bearer`; it never holds the admin key or a project key.
import type {
  Bug, BugChanges, BugFilters, DownloadTicket, Engine, FileKind, List, Project, SessionResponse, User,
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
  if (code === 'invalid_credentials') return 'Wrong email or password.';
  if (code === 'invalid_invite') return 'That invite code is not right. Ask the team owner for the current one.';
  if (code === 'registration_closed') return 'Sign-ups are closed: no invite code is set on the server (LUMALENS_INVITE_CODE).';
  if (code === 'email_taken') return 'There is already an account with this email. Log in instead.';
  if (status === 401) return 'Your session has ended. Please log in again.';
  if (status === 403) return 'Your account may not do that.';
  if (status === 404) return 'Not found. It may have been deleted.';
  if (code === 'project_not_empty') return 'This project still has bug reports. Delete them first.';
  if (code === 'validation_failed') return 'The API rejected the input (validation failed).';
  if (status >= 500) return 'The API had an internal error. Check the Lambda logs in CloudWatch.';
  return `Request failed (HTTP ${status}${code ? `, ${code}` : ''}).`;
}

export interface ApiConfig {
  apiUrl: string;
  /** Session token from POST /auth/login or /auth/register. Absent for those two calls. */
  token?: string;
  /** Called on a 401 with a token: the session expired or was revoked, so sign out. */
  onUnauthorized?: () => void;
}

type Fetch = typeof fetch;

export function createApi(config: ApiConfig, fetchImpl: Fetch = (...args) => fetch(...args)) {
  const base = config.apiUrl.trim().replace(/\/+$/, '');

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (config.token) headers.authorization = `Bearer ${config.token}`;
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
      if (res.status === 401 && config.token) config.onUnauthorized?.();
      throw new ApiError(res.status, code, describeError(res.status, code));
    }
    return json as T;
  }

  const enc = encodeURIComponent;

  return {
    /** The API base URL without a trailing slash, as the game's LumaLensConfig needs it. */
    apiUrl: base,
    register: (input: { name: string; email: string; password: string; inviteCode: string }) =>
      request<SessionResponse>('POST', '/auth/register', input),
    login: (input: { email: string; password: string }) => request<SessionResponse>('POST', '/auth/login', input),
    me: () => request<User>('GET', '/auth/me'),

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
