import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateProjectKey } from '../src/auth.js';
import { handler, INSTANCE_ID, type HttpApiEvent } from '../src/handler.js';
import type { ProjectRecord } from '../src/validation.js';

const ADMIN = 'test-admin-key';
const ID = '11111111-2222-4333-8444-555555555555';
const REPORTS = 'LumaLensReports';
const PROJECTS = 'LumaLensProjects';
const BUCKET = 'lumalens-shots-542230';
const ddbMock = mockClient(DynamoDBDocumentClient);

const PROJECT_ID = '99999999-8888-4777-8666-555555555555';
const OTHER_PROJECT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const { key: PROJECT_KEY, keyHash, keyHint } = generateProjectKey(PROJECT_ID);
const project: ProjectRecord = {
  id: PROJECT_ID,
  name: 'Moon Rover',
  engine: 'unity',
  keyHash,
  keyHint,
  reportCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const validCreate = {
  title: 'Player falls through floor',
  severity: 'high',
  engine: 'unity',
  runContext: 'build',
  buildVersion: '0.3.1',
  platform: 'windows',
};

function event(
  method: string,
  path: string,
  opts: {
    body?: unknown;
    rawBody?: string;
    base64?: boolean;
    /** x-lumalens-admin-key; defaults to the valid admin key, null leaves it out. */
    key?: string | null;
    /** x-lumalens-key (project key). */
    projectKey?: string;
    query?: Record<string, string>;
  } = {},
): HttpApiEvent {
  const headers: Record<string, string> = {};
  // Without an explicit admin key, send the valid one unless the request is a project-key call.
  const admin = opts.key === undefined ? (opts.projectKey === undefined ? ADMIN : null) : opts.key;
  if (admin !== null) headers['x-lumalens-admin-key'] = admin;
  if (opts.projectKey !== undefined) headers['x-lumalens-key'] = opts.projectKey;
  let body = opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  if (opts.base64 && body !== undefined) body = Buffer.from(body, 'utf8').toString('base64');
  return {
    rawPath: path,
    headers,
    queryStringParameters: opts.query,
    body,
    isBase64Encoded: opts.base64 ?? false,
    requestContext: { http: { method }, stage: '$default' },
  };
}

/** Same as event(), as the project above (its key in x-lumalens-key, no admin header). */
const asProject = (method: string, path: string, opts: Parameters<typeof event>[2] = {}) =>
  event(method, path, { ...opts, projectKey: PROJECT_KEY });

const conditionalFailed = () =>
  new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} });

const parse = (body: string | undefined) => JSON.parse(body ?? '');

/** Calls that touched the reports table (the project-key lookup goes to the projects table). */
const reportCalls = () => ddbMock.calls().filter((c) => (c.args[0].input as { TableName?: string }).TableName === REPORTS);

beforeEach(() => {
  ddbMock.reset();
  // The project behind PROJECT_KEY exists unless a test says otherwise.
  ddbMock.on(GetCommand, { TableName: PROJECTS }).resolves({ Item: project });
  process.env.LUMALENS_ADMIN_KEY = ADMIN;
  delete process.env.LUMALENS_KEY;
  process.env.TABLE_NAME = REPORTS;
  process.env.PROJECTS_TABLE_NAME = PROJECTS;
  process.env.BUCKET_NAME = BUCKET;
  // Presigning is done locally (no S3 call), but the signer needs a region and some credentials.
  process.env.AWS_REGION = 'us-east-1';
  process.env.AWS_ACCESS_KEY_ID = 'AKIATESTTESTTESTTEST';
  process.env.AWS_SECRET_ACCESS_KEY = 'test-secret';
  delete process.env.AWS_SESSION_TOKEN;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('admin key auth', () => {
  it('401 when no key header is sent', async () => {
    const res = await handler(event('GET', `/bugs/${ID}`, { key: null }));
    expect(res.statusCode).toBe(401);
    expect(parse(res.body)).toEqual({ error: 'unauthorized' });
    expect(ddbMock.calls()).toHaveLength(0);
  });

  it('401 when the admin key is wrong', async () => {
    const res = await handler(event('GET', `/bugs/${ID}`, { key: 'nope' }));
    expect(res.statusCode).toBe(401);
    expect(ddbMock.calls()).toHaveLength(0);
  });

  it('401 for any admin key when LUMALENS_ADMIN_KEY is not set (fails closed)', async () => {
    delete process.env.LUMALENS_ADMIN_KEY;
    const res = await handler(event('GET', `/bugs/${ID}`, { key: '' }));
    expect(res.statusCode).toBe(401);
  });

  it('the old LUMALENS_KEY no longer grants access', async () => {
    process.env.LUMALENS_KEY = 'legacy';
    const res = await handler(event('GET', `/bugs/${ID}`, { key: null, projectKey: 'legacy' }));
    expect(res.statusCode).toBe(401);
    expect(ddbMock.calls()).toHaveLength(0);
  });
});

describe('project key auth', () => {
  it('key format is llk_<projectId>.<43 base64url chars> with a 4-char hint', () => {
    expect(PROJECT_KEY).toMatch(new RegExp(`^llk_${PROJECT_ID}\\.[A-Za-z0-9_-]{43}$`));
    expect(keyHint).toBe(PROJECT_KEY.slice(-4));
    expect(keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(PROJECT_KEY).not.toContain(keyHash);
  });

  it('loads the project with a consistent read', async () => {
    ddbMock.on(PutCommand).resolves({});
    const res = await handler(asProject('POST', '/bugs', { body: validCreate }));
    expect(res.statusCode).toBe(201);
    const get = ddbMock.commandCalls(GetCommand)[0]!.args[0].input;
    expect(get).toMatchObject({ TableName: PROJECTS, Key: { id: PROJECT_ID }, ConsistentRead: true });
  });

  it('401 without a DynamoDB call when the key is not in project-key format', async () => {
    for (const bad of ['nope', `llk_${PROJECT_ID}`, `llk_not-a-uuid.${'a'.repeat(43)}`, `${PROJECT_KEY}x`]) {
      const res = await handler(event('POST', '/bugs', { projectKey: bad, body: validCreate }));
      expect(res.statusCode).toBe(401);
    }
    expect(ddbMock.calls()).toHaveLength(0);
  });

  it('401 when the project does not exist (e.g. deleted)', async () => {
    ddbMock.on(GetCommand, { TableName: PROJECTS }).resolves({});
    const res = await handler(asProject('POST', '/bugs', { body: validCreate }));
    expect(res.statusCode).toBe(401);
    expect(reportCalls()).toHaveLength(0);
  });

  it('401 when the secret does not match (e.g. the key was rotated)', async () => {
    const rotated = generateProjectKey(PROJECT_ID);
    ddbMock.on(GetCommand, { TableName: PROJECTS }).resolves({ Item: { ...project, keyHash: rotated.keyHash } });
    const res = await handler(asProject('POST', '/bugs', { body: validCreate }));
    expect(res.statusCode).toBe(401);
    expect(reportCalls()).toHaveLength(0);
  });

  it("401 when another project's secret is put behind this project's id", async () => {
    const other = generateProjectKey(OTHER_PROJECT_ID);
    const forged = `llk_${PROJECT_ID}.${other.key.split('.')[1]}`;
    const res = await handler(event('POST', '/bugs', { projectKey: forged, body: validCreate }));
    expect(res.statusCode).toBe(401);
  });

  it.each([
    ['GET', '/bugs'],
    ['GET', `/bugs/${ID}`],
    ['DELETE', `/bugs/${ID}`],
    ['GET', '/uploads'],
    ['GET', '/projects'],
    ['POST', '/projects'],
    ['GET', `/projects/${PROJECT_ID}`],
    ['PUT', `/projects/${PROJECT_ID}`],
    ['POST', `/projects/${PROJECT_ID}/key`],
    ['GET', `/projects/${PROJECT_ID}/bugs`],
    ['GET', '/nope'],
  ])('403 forbidden on %s %s, without touching the reports table', async (method, path) => {
    const res = await handler(asProject(method, path));
    expect(res.statusCode).toBe(403);
    expect(parse(res.body)).toEqual({ error: 'forbidden' });
    expect(ddbMock.calls()).toHaveLength(1); // only the project lookup
  });

  it('admin key wins when both headers are sent', async () => {
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({ Item: { id: ID } });
    const res = await handler(event('GET', `/bugs/${ID}`, { key: ADMIN, projectKey: 'garbage' }));
    expect(res.statusCode).toBe(200);
  });

  it('a wrong admin key is 401 even next to a valid project key', async () => {
    const res = await handler(event('POST', '/bugs', { key: 'nope', projectKey: PROJECT_KEY, body: validCreate }));
    expect(res.statusCode).toBe(401);
    expect(ddbMock.calls()).toHaveLength(0);
  });
});

describe('request parsing and validation', () => {
  it('400 invalid_json on malformed body', async () => {
    const res = await handler(asProject('POST', '/bugs', { rawBody: '{"title":' }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body)).toEqual({ error: 'invalid_json' });
  });

  it('400 validation_failed on unknown field', async () => {
    const res = await handler(asProject('POST', '/bugs', { body: { ...validCreate, hacker: true } }));
    expect(res.statusCode).toBe(400);
    const body = parse(res.body);
    expect(body.error).toBe('validation_failed');
    expect(body.details[0].code).toBe('unrecognized_keys');
  });

  it.each([
    ['id', { id: ID }],
    ['projectId', { projectId: OTHER_PROJECT_ID }],
  ])('400 validation_failed on client-sent %s', async (_label, extra) => {
    const res = await handler(asProject('POST', '/bugs', { body: { ...validCreate, ...extra } }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body).error).toBe('validation_failed');
    expect(reportCalls()).toHaveLength(0);
  });

  it('400 validation_failed on bad enum', async () => {
    const res = await handler(asProject('POST', '/bugs', { body: { ...validCreate, severity: 'apocalyptic' } }));
    expect(res.statusCode).toBe(400);
    const body = parse(res.body);
    expect(body.error).toBe('validation_failed');
    expect(body.details[0].path).toEqual(['severity']);
  });

  it('400 validation_failed when title is longer than 120 chars', async () => {
    const res = await handler(asProject('POST', '/bugs', { body: { ...validCreate, title: 'x'.repeat(121) } }));
    expect(res.statusCode).toBe(400);
    const body = parse(res.body);
    expect(body.error).toBe('validation_failed');
    expect(body.details[0].path).toEqual(['title']);
  });

  it.each([
    ['status', { status: 'closed' }],
    ['runContext', { runContext: 'server' }],
  ])('400 validation_failed on bad %s filter', async (_label, query) => {
    const res = await handler(event('GET', `/projects/${PROJECT_ID}/bugs`, { query }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body).error).toBe('validation_failed');
    expect(ddbMock.calls()).toHaveLength(0);
  });

  it('400 validation_failed on PUT with a non-updatable field', async () => {
    const res = await handler(event('PUT', `/bugs/${ID}`, { body: { title: 'renamed' } }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body).error).toBe('validation_failed');
  });

  it('400 validation_failed on empty PUT body', async () => {
    const res = await handler(event('PUT', `/bugs/${ID}`, { body: {} }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body).error).toBe('validation_failed');
  });
});

describe('x-lumalens-instance header', () => {
  it('is on every response, the same id for the life of the environment', async () => {
    expect(INSTANCE_ID).toMatch(/^[0-9a-f]{8}$/);
    const unauthorized = await handler(event('GET', `/bugs/${ID}`, { key: null }));
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({ Item: { id: ID } });
    const found = await handler(event('GET', `/bugs/${ID}`));
    ddbMock.on(DeleteCommand).resolves({ Attributes: { id: ID } });
    const deleted = await handler(event('DELETE', `/bugs/${ID}`));
    for (const res of [unauthorized, found, deleted]) {
      expect(res.headers?.['x-lumalens-instance']).toBe(INSTANCE_ID);
    }
    expect(found.headers?.['content-type']).toBe('application/json');
  });

  it('is on a 500 as well', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    ddbMock.on(GetCommand, { TableName: REPORTS }).rejects(new Error('boom'));
    const res = await handler(event('GET', `/bugs/${ID}`));
    expect(res.statusCode).toBe(500);
    expect(res.headers?.['x-lumalens-instance']).toBe(INSTANCE_ID);
  });
});

describe('POST /bugs', () => {
  it("201 with server-set fields, defaults and the key's projectId", async () => {
    ddbMock.on(PutCommand).resolves({});
    ddbMock.on(UpdateCommand).resolves({});
    const res = await handler(asProject('POST', '/bugs', { body: validCreate }));
    expect(res.statusCode).toBe(201);
    expect(res.headers?.['content-type']).toBe('application/json');
    const item = parse(res.body);
    expect(item).toMatchObject({ ...validCreate, status: 'open', source: 'manual', projectId: PROJECT_ID });
    expect(item.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(item.createdAt).toBe(item.updatedAt);
    expect(new Date(item.createdAt).toISOString()).toBe(item.createdAt);

    const put = ddbMock.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.TableName).toBe(REPORTS);
    expect(put.ConditionExpression).toBe('attribute_not_exists(id)');
    expect(put.Item).toEqual(item);
  });

  it("updates the project's reportCount, lastReportAt and lastBuildVersion", async () => {
    ddbMock.on(PutCommand).resolves({});
    ddbMock.on(UpdateCommand).resolves({});
    const res = await handler(asProject('POST', '/bugs', { body: validCreate }));
    const item = parse(res.body);

    const updates = ddbMock.commandCalls(UpdateCommand);
    expect(updates).toHaveLength(1);
    const input = updates[0]!.args[0].input;
    expect(input).toMatchObject({
      TableName: PROJECTS,
      Key: { id: PROJECT_ID },
      UpdateExpression: 'SET lastReportAt = :now, lastBuildVersion = :build ADD reportCount :one',
      ConditionExpression: 'attribute_exists(id)',
      ExpressionAttributeValues: { ':now': item.createdAt, ':build': '0.3.1', ':one': 1 },
    });
  });

  it('still 201 when the project stats update fails, and logs it', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    ddbMock.on(PutCommand).resolves({});
    ddbMock.on(UpdateCommand).rejects(new Error('throttled'));
    const res = await handler(asProject('POST', '/bugs', { body: validCreate }));
    expect(res.statusCode).toBe(201);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining(PROJECT_ID), expect.any(Error));
  });

  it('does not update the project when the bug write fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    ddbMock.on(PutCommand).rejects(new Error('boom'));
    const res = await handler(asProject('POST', '/bugs', { body: validCreate }));
    expect(res.statusCode).toBe(500);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('accepts a base64-encoded body', async () => {
    ddbMock.on(PutCommand).resolves({});
    const res = await handler(asProject('POST', '/bugs', { body: validCreate, base64: true }));
    expect(res.statusCode).toBe(201);
  });

  it('403 with the admin key: only a project key says which project a bug belongs to', async () => {
    const res = await handler(event('POST', '/bugs', { body: validCreate }));
    expect(res.statusCode).toBe(403);
    expect(ddbMock.calls()).toHaveLength(0);
  });
});

describe('GET /bugs (removed)', () => {
  it('404 for the admin key', async () => {
    const res = await handler(event('GET', '/bugs'));
    expect(res.statusCode).toBe(404);
    expect(ddbMock.calls()).toHaveLength(0);
  });
});

describe('POST /projects', () => {
  it('201 with the project (no keyHash) and the full key, storing only its hash', async () => {
    ddbMock.on(PutCommand).resolves({});
    const res = await handler(event('POST', '/projects', { body: { name: ' Moon Rover ', engine: 'unity' } }));
    expect(res.statusCode).toBe(201);
    const { project: created, projectKey } = parse(res.body);
    expect(created).toMatchObject({ name: 'Moon Rover', engine: 'unity', reportCount: 0 });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.createdAt).toBe(created.updatedAt);
    expect(created).not.toHaveProperty('keyHash');
    expect(created).not.toHaveProperty('lastReportAt');
    expect(projectKey).toMatch(new RegExp(`^llk_${created.id}\\.[A-Za-z0-9_-]{43}$`));
    expect(created.keyHint).toBe(projectKey.slice(-4));

    const put = ddbMock.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.TableName).toBe(PROJECTS);
    expect(put.ConditionExpression).toBe('attribute_not_exists(id)');
    expect(put.Item!.keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(put.Item)).not.toContain(projectKey.split('.')[1]);
  });

  it('the returned key works as a project key', async () => {
    ddbMock.on(PutCommand).resolves({});
    const res = await handler(event('POST', '/projects', { body: { name: 'Moon Rover', engine: 'unity' } }));
    const { projectKey } = parse(res.body);
    const stored = ddbMock.commandCalls(PutCommand)[0]!.args[0].input.Item;

    ddbMock.on(GetCommand, { TableName: PROJECTS }).resolves({ Item: stored });
    const bug = await handler(event('POST', '/bugs', { projectKey, body: validCreate }));
    expect(bug.statusCode).toBe(201);
    expect(parse(bug.body).projectId).toBe(stored!.id);
  });

  it.each([
    ['bad engine', { name: 'x', engine: 'cryengine' }],
    ['client-sent keyHash', { name: 'x', engine: 'unity', keyHash: 'abc' }],
  ])('400 validation_failed on %s', async (_label, body) => {
    const res = await handler(event('POST', '/projects', { body }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body).error).toBe('validation_failed');
    expect(ddbMock.calls()).toHaveLength(0);
  });
});

describe('GET /projects', () => {
  it('200 with most recent report first, projects without reports last, no keyHash', async () => {
    const p = (id: string, createdAt: string, lastReportAt?: string) =>
      ({ ...project, id, createdAt, ...(lastReportAt ? { lastReportAt } : {}) });
    ddbMock
      .on(ScanCommand)
      .resolvesOnce({
        Items: [p('quiet-old', '2026-01-01T00:00:00.000Z'), p('busy', '2026-01-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')],
        LastEvaluatedKey: { id: 'busy' },
      })
      .resolvesOnce({
        Items: [p('quiet-new', '2026-02-01T00:00:00.000Z'), p('older', '2026-01-01T00:00:00.000Z', '2026-02-15T00:00:00.000Z')],
      });

    const res = await handler(event('GET', '/projects'));
    expect(res.statusCode).toBe(200);
    const body = parse(res.body);
    expect(body.count).toBe(4);
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(['busy', 'older', 'quiet-new', 'quiet-old']);
    expect(body.items.every((i: object) => !('keyHash' in i))).toBe(true);

    const scans = ddbMock.commandCalls(ScanCommand);
    expect(scans[0]!.args[0].input.TableName).toBe(PROJECTS);
    expect(scans[1]!.args[0].input.ExclusiveStartKey).toEqual({ id: 'busy' });
  });
});

describe('GET /projects/{id}', () => {
  it('200 without keyHash', async () => {
    const res = await handler(event('GET', `/projects/${PROJECT_ID}`));
    expect(res.statusCode).toBe(200);
    const body = parse(res.body);
    expect(body).toMatchObject({ id: PROJECT_ID, name: 'Moon Rover', keyHint });
    expect(body).not.toHaveProperty('keyHash');
  });

  it('404 when missing', async () => {
    ddbMock.on(GetCommand, { TableName: PROJECTS }).resolves({});
    const res = await handler(event('GET', `/projects/${PROJECT_ID}`));
    expect(res.statusCode).toBe(404);
  });
});

describe('PUT /projects/{id}', () => {
  it('200 with the updated project, without keyHash', async () => {
    ddbMock.on(UpdateCommand).resolves({ Attributes: { ...project, name: 'Sun Rover' } });
    const res = await handler(event('PUT', `/projects/${PROJECT_ID}`, { body: { name: 'Sun Rover' } }));
    expect(res.statusCode).toBe(200);
    expect(parse(res.body)).toMatchObject({ id: PROJECT_ID, name: 'Sun Rover' });
    expect(parse(res.body)).not.toHaveProperty('keyHash');

    const input = ddbMock.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input).toMatchObject({
      TableName: PROJECTS,
      Key: { id: PROJECT_ID },
      UpdateExpression: 'SET #name = :name, #updatedAt = :updatedAt',
      ConditionExpression: 'attribute_exists(id)',
      ReturnValues: 'ALL_NEW',
    });
  });

  it('404 when missing', async () => {
    ddbMock.on(UpdateCommand).rejects(conditionalFailed());
    const res = await handler(event('PUT', `/projects/${PROJECT_ID}`, { body: { description: 'x' } }));
    expect(res.statusCode).toBe(404);
  });

  it.each([
    ['engine', { engine: 'godot' }],
    ['reportCount', { reportCount: 0 }],
    ['empty body', {}],
  ])('400 validation_failed on %s', async (_label, body) => {
    const res = await handler(event('PUT', `/projects/${PROJECT_ID}`, { body }));
    expect(res.statusCode).toBe(400);
    expect(ddbMock.calls()).toHaveLength(0);
  });
});

describe('DELETE /projects/{id}', () => {
  it('204 when the project has no bugs', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    ddbMock.on(DeleteCommand).resolves({});
    const res = await handler(event('DELETE', `/projects/${PROJECT_ID}`));
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe('');

    const query = ddbMock.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(query).toMatchObject({
      TableName: REPORTS,
      IndexName: 'byProject',
      KeyConditionExpression: '#projectId = :projectId',
      ExpressionAttributeValues: { ':projectId': PROJECT_ID },
      Limit: 1,
    });
    const del = ddbMock.commandCalls(DeleteCommand)[0]!.args[0].input;
    expect(del).toMatchObject({ TableName: PROJECTS, Key: { id: PROJECT_ID }, ConditionExpression: 'attribute_exists(id)' });
  });

  it('409 project_not_empty when it still has bugs, without deleting', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [{ id: ID }] });
    const res = await handler(event('DELETE', `/projects/${PROJECT_ID}`));
    expect(res.statusCode).toBe(409);
    expect(parse(res.body)).toEqual({ error: 'project_not_empty' });
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('404 when missing, without checking bugs', async () => {
    ddbMock.on(GetCommand, { TableName: PROJECTS }).resolves({});
    const res = await handler(event('DELETE', `/projects/${PROJECT_ID}`));
    expect(res.statusCode).toBe(404);
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('404 when it is deleted between the check and the delete', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    ddbMock.on(DeleteCommand).rejects(conditionalFailed());
    const res = await handler(event('DELETE', `/projects/${PROJECT_ID}`));
    expect(res.statusCode).toBe(404);
  });

  it('403 for a project key, even on its own project', async () => {
    const res = await handler(asProject('DELETE', `/projects/${PROJECT_ID}`));
    expect(res.statusCode).toBe(403);
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0);
  });
});

describe('POST /projects/{id}/key', () => {
  it('201 with a new key; the stored hash changes so the old key stops working', async () => {
    ddbMock.on(UpdateCommand).resolves({ Attributes: { ...project } });
    const res = await handler(event('POST', `/projects/${PROJECT_ID}/key`));
    expect(res.statusCode).toBe(201);
    const { projectKey } = parse(res.body);
    expect(Object.keys(parse(res.body))).toEqual(['projectKey']);
    expect(projectKey).toMatch(new RegExp(`^llk_${PROJECT_ID}\\.`));
    expect(projectKey).not.toBe(PROJECT_KEY);

    const input = ddbMock.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.TableName).toBe(PROJECTS);
    expect(input.ConditionExpression).toBe('attribute_exists(id)');
    const newHash = input.ExpressionAttributeValues![':keyHash'];
    expect(newHash).toMatch(/^[0-9a-f]{64}$/);
    expect(newHash).not.toBe(keyHash);
    expect(input.ExpressionAttributeValues![':keyHint']).toBe(projectKey.slice(-4));

    // With the new hash stored, the old key is rejected and the new one accepted.
    ddbMock.on(GetCommand, { TableName: PROJECTS }).resolves({ Item: { ...project, keyHash: newHash } });
    ddbMock.on(PutCommand).resolves({});
    expect((await handler(asProject('POST', '/bugs', { body: validCreate }))).statusCode).toBe(401);
    expect((await handler(event('POST', '/bugs', { projectKey, body: validCreate }))).statusCode).toBe(201);
  });

  it('404 when the project is missing', async () => {
    ddbMock.on(UpdateCommand).rejects(conditionalFailed());
    const res = await handler(event('POST', `/projects/${PROJECT_ID}/key`));
    expect(res.statusCode).toBe(404);
  });

  it('404 on GET (the key is never readable)', async () => {
    const res = await handler(event('GET', `/projects/${PROJECT_ID}/key`));
    expect(res.statusCode).toBe(404);
    expect(ddbMock.calls()).toHaveLength(0);
  });
});

describe('GET /projects/{id}/bugs', () => {
  it('404 when the project does not exist, without querying bugs', async () => {
    ddbMock.on(GetCommand, { TableName: PROJECTS }).resolves({});
    const res = await handler(event('GET', `/projects/${PROJECT_ID}/bugs`));
    expect(res.statusCode).toBe(404);
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it('200 querying the byProject index newest first, with filters and pagination', async () => {
    ddbMock
      .on(QueryCommand)
      .resolvesOnce({ Items: [{ id: 'b' }], LastEvaluatedKey: { id: 'b' } })
      .resolvesOnce({ Items: [{ id: 'a' }] });

    const res = await handler(event('GET', `/projects/${PROJECT_ID}/bugs`, {
      query: { status: 'open', buildVersion: '0.3.1', runContext: 'build' },
    }));
    expect(res.statusCode).toBe(200);
    const body = parse(res.body);
    expect(body).toEqual({ items: [{ id: 'b' }, { id: 'a' }], count: 2 });

    const queries = ddbMock.commandCalls(QueryCommand);
    expect(queries).toHaveLength(2);
    const first = queries[0]!.args[0].input;
    expect(first).toMatchObject({
      TableName: REPORTS,
      IndexName: 'byProject',
      KeyConditionExpression: '#projectId = :projectId',
      ScanIndexForward: false,
      FilterExpression: '#status = :status AND #buildVersion = :buildVersion AND #runContext = :runContext',
      ExpressionAttributeValues: {
        ':projectId': PROJECT_ID,
        ':status': 'open',
        ':buildVersion': '0.3.1',
        ':runContext': 'build',
      },
    });
    expect(queries[1]!.args[0].input.ExclusiveStartKey).toEqual({ id: 'b' });
  });

  it('no FilterExpression without filters', async () => {
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    const res = await handler(event('GET', `/projects/${PROJECT_ID}/bugs`));
    expect(parse(res.body)).toEqual({ items: [], count: 0 });
    expect(ddbMock.commandCalls(QueryCommand)[0]!.args[0].input.FilterExpression).toBeUndefined();
  });

  it('stops paging and caps at 500 items', async () => {
    const page = (start: number) => Array.from({ length: 300 }, (_, i) => ({ id: `b${start + i}` }));
    ddbMock
      .on(QueryCommand)
      .resolvesOnce({ Items: page(0), LastEvaluatedKey: { id: 'x' } })
      .resolvesOnce({ Items: page(300), LastEvaluatedKey: { id: 'y' } })
      .resolves({ Items: page(600) });
    const res = await handler(event('GET', `/projects/${PROJECT_ID}/bugs`));
    expect(parse(res.body).count).toBe(500);
    expect(ddbMock.commandCalls(QueryCommand)).toHaveLength(2);
  });

  it('404 on other methods', async () => {
    const res = await handler(event('POST', `/projects/${PROJECT_ID}/bugs`, { body: validCreate }));
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /bugs/{id}', () => {
  it('200 when found', async () => {
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({ Item: { id: ID, title: 't' } });
    const res = await handler(event('GET', `/bugs/${ID}`));
    expect(res.statusCode).toBe(200);
    expect(parse(res.body).id).toBe(ID);
  });

  it('404 when missing', async () => {
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({});
    const res = await handler(event('GET', `/bugs/${ID}`));
    expect(res.statusCode).toBe(404);
    expect(parse(res.body)).toEqual({ error: 'not_found' });
  });
});

describe('PUT /bugs/{id} (admin)', () => {
  it('200 with the updated item, on any project', async () => {
    ddbMock.on(UpdateCommand).resolves({ Attributes: { id: ID, status: 'fixed' } });
    const res = await handler(event('PUT', `/bugs/${ID}`, { body: { status: 'fixed' } }));
    expect(res.statusCode).toBe(200);
    expect(parse(res.body)).toEqual({ id: ID, status: 'fixed' });

    const input = ddbMock.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.ConditionExpression).toBe('attribute_exists(id)');
    expect(input.ReturnValues).toBe('ALL_NEW');
    expect(input.UpdateExpression).toBe('SET #status = :status, #updatedAt = :updatedAt');
  });

  it('404 when missing', async () => {
    ddbMock.on(UpdateCommand).rejects(conditionalFailed());
    const res = await handler(event('PUT', `/bugs/${ID}`, { body: { severity: 'crash' } }));
    expect(res.statusCode).toBe(404);
  });

  it('200 setting screenshotKey and logKey alone', async () => {
    const keys = { screenshotKey: `screenshots/${PROJECT_ID}/${ID}.png`, logKey: `logs/${PROJECT_ID}/${ID}.txt` };
    ddbMock.on(UpdateCommand).resolves({ Attributes: { id: ID, ...keys } });
    const res = await handler(event('PUT', `/bugs/${ID}`, { body: keys }));
    expect(res.statusCode).toBe(200);
    expect(parse(res.body)).toMatchObject(keys);

    const input = ddbMock.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.UpdateExpression).toBe(
      'SET #screenshotKey = :screenshotKey, #logKey = :logKey, #updatedAt = :updatedAt',
    );
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':screenshotKey': keys.screenshotKey,
      ':logKey': keys.logKey,
    });
  });

  it.each([
    ['screenshotKey outside screenshots/', { screenshotKey: `logs/${ID}.txt` }],
    ['logKey outside logs/', { logKey: `../${ID}.txt` }],
    ['screenshotKey over 200 chars', { screenshotKey: `screenshots/${'x'.repeat(190)}` }],
    ['non-string logKey', { logKey: 42 }],
  ])('400 validation_failed on %s', async (_label, body) => {
    const res = await handler(event('PUT', `/bugs/${ID}`, { body }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body).error).toBe('validation_failed');
    expect(ddbMock.calls()).toHaveLength(0);
  });
});

describe('PUT /bugs/{id} (project key)', () => {
  const ownKeys = { screenshotKey: `screenshots/${PROJECT_ID}/${ID}.png`, logKey: `logs/${PROJECT_ID}/${ID}.txt` };

  it("200 on its own bug, with the project in the update's condition", async () => {
    ddbMock.on(UpdateCommand).resolves({ Attributes: { id: ID, ...ownKeys } });
    const res = await handler(asProject('PUT', `/bugs/${ID}`, { body: ownKeys }));
    expect(res.statusCode).toBe(200);

    const input = ddbMock.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.TableName).toBe(REPORTS);
    expect(input.ConditionExpression).toBe('attribute_exists(id) AND #projectId = :projectId');
    expect(input.ExpressionAttributeValues).toMatchObject({ ':projectId': PROJECT_ID });
    // projectId is only checked, never written.
    expect(input.UpdateExpression).toBe(
      'SET #screenshotKey = :screenshotKey, #logKey = :logKey, #updatedAt = :updatedAt',
    );
  });

  it("404 on another project's bug (same as a missing one)", async () => {
    ddbMock.on(UpdateCommand).rejects(conditionalFailed());
    const res = await handler(asProject('PUT', `/bugs/${ID}`, { body: { logKey: ownKeys.logKey } }));
    expect(res.statusCode).toBe(404);
    expect(parse(res.body)).toEqual({ error: 'not_found' });
  });

  it.each([
    ['status', { status: 'fixed' }],
    ['severity', { severity: 'crash' }],
    ['description', { description: 'x' }],
  ])('400 with %s', async (_label, body) => {
    const res = await handler(asProject('PUT', `/bugs/${ID}`, { body }));
    expect(res.statusCode).toBe(400);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it.each([
    ["another project's file", { screenshotKey: `screenshots/${OTHER_PROJECT_ID}/${ID}.png` }],
    ["another bug's file", { logKey: `logs/${PROJECT_ID}/${OTHER_PROJECT_ID}.txt` }],
    ['the pre-projects layout', { screenshotKey: `screenshots/${ID}.png` }],
  ])('400 validation_failed when a key points at %s', async (_label, body) => {
    const res = await handler(asProject('PUT', `/bugs/${ID}`, { body }));
    expect(res.statusCode).toBe(400);
    const parsed = parse(res.body);
    expect(parsed.error).toBe('validation_failed');
    expect(parsed.details[0].path).toEqual([Object.keys(body)[0]]);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });
});

describe('POST /uploads', () => {
  it('401 without any key', async () => {
    const res = await handler(event('POST', '/uploads', { key: null, body: { bugId: ID, kind: 'screenshot' } }));
    expect(res.statusCode).toBe(401);
    expect(ddbMock.calls()).toHaveLength(0);
  });

  it.each([
    ['missing kind', { bugId: ID }],
    ['bad kind', { bugId: ID, kind: 'video' }],
    ['non-uuid bugId', { bugId: '../etc/passwd', kind: 'log' }],
    ['unknown field', { bugId: ID, kind: 'log', key: 'logs/evil.txt' }],
  ])('400 validation_failed on %s', async (_label, body) => {
    const res = await handler(asProject('POST', '/uploads', { body }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body).error).toBe('validation_failed');
    expect(reportCalls()).toHaveLength(0);
  });

  it('400 invalid_json on malformed body', async () => {
    const res = await handler(asProject('POST', '/uploads', { rawBody: '{' }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body)).toEqual({ error: 'invalid_json' });
  });

  it('404 not_found when the bug does not exist', async () => {
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({});
    const res = await handler(asProject('POST', '/uploads', { body: { bugId: ID, kind: 'screenshot' } }));
    expect(res.statusCode).toBe(404);
    expect(parse(res.body)).toEqual({ error: 'not_found' });
    const get = ddbMock.commandCalls(GetCommand, { TableName: REPORTS })[0]!.args[0].input;
    expect(get).toMatchObject({ Key: { id: ID }, ProjectionExpression: 'id, projectId' });
  });

  it("404 not_found when the bug belongs to another project", async () => {
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({ Item: { id: ID, projectId: OTHER_PROJECT_ID } });
    const res = await handler(asProject('POST', '/uploads', { body: { bugId: ID, kind: 'screenshot' } }));
    expect(res.statusCode).toBe(404);
    expect(parse(res.body)).toEqual({ error: 'not_found' });
  });

  it('404 not_found for a bug without a projectId', async () => {
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({ Item: { id: ID } });
    const res = await handler(event('POST', '/uploads', { body: { bugId: ID, kind: 'log' } }));
    expect(res.statusCode).toBe(404);
  });

  it.each([
    ['screenshot', `screenshots/${PROJECT_ID}/${ID}.png`, 'image/png'],
    ['log', `logs/${PROJECT_ID}/${ID}.txt`, 'text/plain'],
  ])('201 with a presigned PUT URL for a %s under the project prefix', async (kind, key, contentType) => {
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({ Item: { id: ID, projectId: PROJECT_ID } });
    const res = await handler(asProject('POST', '/uploads', { body: { bugId: ID, kind } }));
    expect(res.statusCode).toBe(201);
    const body = parse(res.body);
    expect(body).toMatchObject({ key, contentType, expiresIn: 300 });
    expect(Object.keys(body).sort()).toEqual(['contentType', 'expiresIn', 'key', 'uploadUrl']);

    const url = new URL(body.uploadUrl);
    expect(url.protocol).toBe('https:');
    expect(url.hostname).toContain(BUCKET);
    expect(url.pathname).toContain(key);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    // Content-Type is a signed header, so a PUT with any other type is rejected by S3.
    expect(url.searchParams.get('X-Amz-SignedHeaders')?.split(';')).toContain('content-type');
    // No precomputed body checksum (it would be the empty-body CRC32 and break the real PUT).
    expect([...url.searchParams.keys()].some((k) => k.toLowerCase().startsWith('x-amz-checksum'))).toBe(false);
  });

  it("201 for the admin key, under the bug's own project prefix", async () => {
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({ Item: { id: ID, projectId: OTHER_PROJECT_ID } });
    const res = await handler(event('POST', '/uploads', { body: { bugId: ID, kind: 'log' } }));
    expect(res.statusCode).toBe(201);
    expect(parse(res.body).key).toBe(`logs/${OTHER_PROJECT_ID}/${ID}.txt`);
  });

  it('500 internal_error and logs when BUCKET_NAME is missing', async () => {
    delete process.env.BUCKET_NAME;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({ Item: { id: ID, projectId: PROJECT_ID } });
    const res = await handler(asProject('POST', '/uploads', { body: { bugId: ID, kind: 'log' } }));
    expect(res.statusCode).toBe(500);
    expect(parse(res.body)).toEqual({ error: 'internal_error' });
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('BUCKET_NAME'));
  });

  it('404 on GET /uploads for the admin key', async () => {
    const res = await handler(event('GET', '/uploads'));
    expect(res.statusCode).toBe(404);
  });
});

describe('POST /downloads', () => {
  const SHOT_KEY = `screenshots/${PROJECT_ID}/${ID}.png`;
  const LOG_KEY = `logs/${PROJECT_ID}/${ID}.txt`;
  const withFiles = () =>
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({
      Item: { id: ID, projectId: PROJECT_ID, screenshotKey: SHOT_KEY, logKey: LOG_KEY },
    });

  it('401 without any key', async () => {
    const res = await handler(event('POST', '/downloads', { key: null, body: { bugId: ID, kind: 'screenshot' } }));
    expect(res.statusCode).toBe(401);
  });

  it('403 for a project key: game builds can only write', async () => {
    withFiles();
    const res = await handler(asProject('POST', '/downloads', { body: { bugId: ID, kind: 'screenshot' } }));
    expect(res.statusCode).toBe(403);
    expect(reportCalls()).toHaveLength(0);
  });

  it.each([
    ['missing kind', { bugId: ID }],
    ['bad kind', { bugId: ID, kind: 'video' }],
    ['non-uuid bugId', { bugId: '../etc/passwd', kind: 'log' }],
    ['unknown field', { bugId: ID, kind: 'log', key: 'logs/evil.txt' }],
  ])('400 validation_failed on %s', async (_label, body) => {
    const res = await handler(event('POST', '/downloads', { body }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body).error).toBe('validation_failed');
    expect(reportCalls()).toHaveLength(0);
  });

  it('404 not_found when the bug does not exist', async () => {
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({});
    const res = await handler(event('POST', '/downloads', { body: { bugId: ID, kind: 'screenshot' } }));
    expect(res.statusCode).toBe(404);
    const get = ddbMock.commandCalls(GetCommand, { TableName: REPORTS })[0]!.args[0].input;
    expect(get).toMatchObject({ Key: { id: ID }, ProjectionExpression: 'id, screenshotKey, logKey' });
  });

  it.each([['screenshot'], ['log']])('404 not_found when the bug has no %s attached', async (kind) => {
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({ Item: { id: ID, projectId: PROJECT_ID } });
    const res = await handler(event('POST', '/downloads', { body: { bugId: ID, kind } }));
    expect(res.statusCode).toBe(404);
    expect(parse(res.body)).toEqual({ error: 'not_found' });
  });

  it.each([
    ['screenshot', SHOT_KEY, 'image/png'],
    ['log', LOG_KEY, 'text/plain'],
  ])('200 with a presigned GET URL for the stored %s key', async (kind, key, contentType) => {
    withFiles();
    const res = await handler(event('POST', '/downloads', { body: { bugId: ID, kind } }));
    expect(res.statusCode).toBe(200);
    const body = parse(res.body);
    expect(body).toMatchObject({ key, contentType, expiresIn: 300 });
    expect(Object.keys(body).sort()).toEqual(['contentType', 'downloadUrl', 'expiresIn', 'key']);

    const url = new URL(body.downloadUrl);
    expect(url.protocol).toBe('https:');
    expect(url.hostname).toContain(BUCKET);
    expect(url.pathname).toContain(key);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    // Only host is signed: a plain <img src> or fetch() can use it without extra headers.
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
  });

  it('presigns the key stored on the bug, not one built from the request', async () => {
    const legacy = `screenshots/${ID}.png`;
    ddbMock.on(GetCommand, { TableName: REPORTS }).resolves({ Item: { id: ID, screenshotKey: legacy } });
    const res = await handler(event('POST', '/downloads', { body: { bugId: ID, kind: 'screenshot' } }));
    expect(res.statusCode).toBe(200);
    expect(parse(res.body).key).toBe(legacy);
  });

  it('500 internal_error and logs when BUCKET_NAME is missing', async () => {
    delete process.env.BUCKET_NAME;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    withFiles();
    const res = await handler(event('POST', '/downloads', { body: { bugId: ID, kind: 'log' } }));
    expect(res.statusCode).toBe(500);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('BUCKET_NAME'));
  });

  it('404 on GET /downloads', async () => {
    const res = await handler(event('GET', '/downloads'));
    expect(res.statusCode).toBe(404);
  });
});

describe('DELETE /bugs/{id}', () => {
  it('204 with empty body', async () => {
    ddbMock.on(DeleteCommand).resolves({});
    const res = await handler(event('DELETE', `/bugs/${ID}`));
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe('');
    expect(ddbMock.commandCalls(DeleteCommand)[0]!.args[0].input.ConditionExpression).toBe('attribute_exists(id)');
  });

  it('404 when missing', async () => {
    ddbMock.on(DeleteCommand).rejects(conditionalFailed());
    const res = await handler(event('DELETE', `/bugs/${ID}`));
    expect(res.statusCode).toBe(404);
  });
});

describe('routing and errors', () => {
  it('404 on unknown route', async () => {
    const res = await handler(event('GET', '/nope'));
    expect(res.statusCode).toBe(404);
    expect(parse(res.body)).toEqual({ error: 'not_found' });
  });

  it('404 on unsupported method for a known path', async () => {
    const res = await handler(event('PATCH', '/bugs'));
    expect(res.statusCode).toBe(404);
  });

  it('500 internal_error and logs the real error', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    ddbMock.on(GetCommand, { TableName: REPORTS }).rejects(new Error('boom'));
    const res = await handler(event('GET', `/bugs/${ID}`));
    expect(res.statusCode).toBe(500);
    expect(parse(res.body)).toEqual({ error: 'internal_error' });
    expect(spy).toHaveBeenCalled();
  });
});
