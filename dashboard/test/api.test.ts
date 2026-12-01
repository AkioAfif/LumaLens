import { describe, expect, it } from 'vitest';
import { ApiError, createApi, describeError } from '../src/api';

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(status: number, body?: unknown) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(status === 204 ? null : text, { status });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

const config = { apiUrl: 'https://api.example.test/ ', adminKey: ' admin-secret ' };

describe('createApi', () => {
  it('sends the trimmed admin key, never a project key, to the trimmed base URL', async () => {
    const { calls, impl } = fakeFetch(200, { items: [], count: 0 });
    await createApi(config, impl).listProjects();
    expect(calls[0]!.url).toBe('https://api.example.test/projects');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['x-lumalens-admin-key']).toBe('admin-secret');
    expect(headers['x-lumalens-key']).toBeUndefined();
    expect(headers['content-type']).toBeUndefined();
  });

  it('sends JSON bodies with a content type', async () => {
    const { calls, impl } = fakeFetch(201, { project: { id: 'p' }, projectKey: 'llk_x' });
    const res = await createApi(config, impl).createProject({ name: 'Game', engine: 'unity' });
    expect(res.projectKey).toBe('llk_x');
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>)['content-type']).toBe('application/json');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ name: 'Game', engine: 'unity' });
  });

  it('builds the bug list query from set filters only', async () => {
    const { calls, impl } = fakeFetch(200, { items: [], count: 0 });
    await createApi(config, impl).listBugs('p1', { status: 'open', buildVersion: '', runContext: 'build' });
    expect(calls[0]!.url).toBe('https://api.example.test/projects/p1/bugs?status=open&runContext=build');
  });

  it('escapes ids in paths', async () => {
    const { calls, impl } = fakeFetch(200, {});
    await createApi(config, impl).getBug('a/b');
    expect(calls[0]!.url).toBe('https://api.example.test/bugs/a%2Fb');
  });

  it('asks for a download ticket with POST /downloads', async () => {
    const { calls, impl } = fakeFetch(200, { downloadUrl: 'https://s3/x', key: 'k', contentType: 'image/png', expiresIn: 300 });
    const t = await createApi(config, impl).download('b1', 'screenshot');
    expect(t.downloadUrl).toBe('https://s3/x');
    expect(calls[0]!.url).toBe('https://api.example.test/downloads');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ bugId: 'b1', kind: 'screenshot' });
  });

  it('returns undefined for 204', async () => {
    const { impl } = fakeFetch(204);
    await expect(createApi(config, impl).deleteBug('b1')).resolves.toBeUndefined();
  });

  it.each([
    [401, { error: 'unauthorized' }, /admin key was rejected/],
    [403, { error: 'forbidden' }, /needs the admin key/],
    [404, { error: 'not_found' }, /Not found/],
    [409, { error: 'project_not_empty' }, /Delete them first/],
    [500, { error: 'internal_error' }, /CloudWatch/],
  ])('maps HTTP %i to an ApiError with a readable message', async (status, body, message) => {
    const { impl } = fakeFetch(status, body);
    const err = await createApi(config, impl).listProjects().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(status);
    expect((err as ApiError).code).toBe(body.error);
    expect((err as ApiError).message).toMatch(message);
  });

  it('turns a network or CORS failure into status 0', async () => {
    const impl = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    const err = (await createApi(config, impl).listProjects().catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(0);
    expect(err.message).toMatch(/CORS/);
  });

  it('copes with a non-JSON error body', async () => {
    const { impl } = fakeFetch(502, '<html>Bad gateway</html>');
    const err = (await createApi(config, impl).listProjects().catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(502);
    expect(err.code).toBe('');
  });
});

describe('describeError', () => {
  it('names the status for unknown cases', () => {
    expect(describeError(418, 'teapot')).toBe('Request failed (HTTP 418, teapot).');
  });
});
