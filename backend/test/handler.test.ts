import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateProjectKey } from '../src/auth.js';
import { handler, type HttpApiEvent } from '../src/handler.js';
import type { ProjectRecord } from '../src/validation.js';

const ADMIN = 'test-admin-key';
const ID = '11111111-2222-4333-8444-555555555555';
const ddbMock = mockClient(DynamoDBDocumentClient);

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

const conditionalFailed = () =>
  new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} });

const parse = (body: string | undefined) => JSON.parse(body ?? '');

const BUCKET = 'lumalens-shots-542230';

beforeEach(() => {
  ddbMock.reset();
  process.env.LUMALENS_ADMIN_KEY = ADMIN;
  delete process.env.LUMALENS_KEY;
  process.env.TABLE_NAME = 'LumaLensReports';
  process.env.PROJECTS_TABLE_NAME = 'LumaLensProjects';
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

describe('auth', () => {
  it('401 when no key header is sent', async () => {
    const res = await handler(event('GET', '/bugs', { key: null }));
    expect(res.statusCode).toBe(401);
    expect(parse(res.body)).toEqual({ error: 'unauthorized' });
    expect(ddbMock.calls()).toHaveLength(0);
  });

  it('401 when the admin key is wrong', async () => {
    const res = await handler(event('GET', '/bugs', { key: 'nope' }));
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
  const PROJECT_ID = '99999999-8888-4777-8666-555555555555';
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
  const withProject = () =>
    ddbMock.on(GetCommand, { TableName: 'LumaLensProjects' }).resolves({ Item: project });

  it('key format is llk_<projectId>.<43 base64url chars> with a 4-char hint', () => {
    expect(PROJECT_KEY).toMatch(new RegExp(`^llk_${PROJECT_ID}\\.[A-Za-z0-9_-]{43}$`));
    expect(keyHint).toBe(PROJECT_KEY.slice(-4));
    expect(keyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(PROJECT_KEY).not.toContain(keyHash);
  });

  it('201 on POST /bugs, loading the project with a consistent read', async () => {
    withProject();
    ddbMock.on(PutCommand).resolves({});
    const res = await handler(event('POST', '/bugs', { projectKey: PROJECT_KEY, body: validCreate }));
    expect(res.statusCode).toBe(201);
    const get = ddbMock.commandCalls(GetCommand)[0]!.args[0].input;
    expect(get).toMatchObject({ TableName: 'LumaLensProjects', Key: { id: PROJECT_ID }, ConsistentRead: true });
  });

  it('401 without a DynamoDB call when the key is not in project-key format', async () => {
    for (const bad of ['nope', `llk_${PROJECT_ID}`, `llk_not-a-uuid.${'a'.repeat(43)}`, `${PROJECT_KEY}x`]) {
      const res = await handler(event('POST', '/bugs', { projectKey: bad, body: validCreate }));
      expect(res.statusCode).toBe(401);
    }
    expect(ddbMock.calls()).toHaveLength(0);
  });

  it('401 when the project does not exist (e.g. deleted)', async () => {
    ddbMock.on(GetCommand, { TableName: 'LumaLensProjects' }).resolves({});
    const res = await handler(event('POST', '/bugs', { projectKey: PROJECT_KEY, body: validCreate }));
    expect(res.statusCode).toBe(401);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('401 when the secret does not match (e.g. the key was rotated)', async () => {
    const rotated = generateProjectKey(PROJECT_ID);
    ddbMock.on(GetCommand, { TableName: 'LumaLensProjects' }).resolves({ Item: { ...project, keyHash: rotated.keyHash } });
    const res = await handler(event('POST', '/bugs', { projectKey: PROJECT_KEY, body: validCreate }));
    expect(res.statusCode).toBe(401);
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  it("401 when another project's secret is put behind this project's id", async () => {
    const other = generateProjectKey('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    withProject();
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
    ['GET', '/nope'],
  ])('403 forbidden on %s %s, without touching the reports table', async (method, path) => {
    withProject();
    const res = await handler(event(method, path, { projectKey: PROJECT_KEY }));
    expect(res.statusCode).toBe(403);
    expect(parse(res.body)).toEqual({ error: 'forbidden' });
    expect(ddbMock.calls()).toHaveLength(1); // only the project lookup
  });

  it('PUT /bugs/{id} may set screenshotKey and logKey', async () => {
    withProject();
    ddbMock.on(UpdateCommand).resolves({ Attributes: { id: ID, logKey: `logs/${ID}.txt` } });
    const res = await handler(event('PUT', `/bugs/${ID}`, { projectKey: PROJECT_KEY, body: { logKey: `logs/${ID}.txt` } }));
    expect(res.statusCode).toBe(200);
  });

  it.each([
    ['status', { status: 'fixed' }],
    ['severity', { severity: 'crash' }],
    ['description', { description: 'x' }],
  ])('PUT /bugs/{id} with %s is 400 for a project key', async (_label, body) => {
    withProject();
    const res = await handler(event('PUT', `/bugs/${ID}`, { projectKey: PROJECT_KEY, body }));
    expect(res.statusCode).toBe(400);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('admin key wins when both headers are sent', async () => {
    ddbMock.on(GetCommand, { TableName: 'LumaLensReports' }).resolves({ Item: { id: ID } });
    const res = await handler(event('GET', `/bugs/${ID}`, { key: ADMIN, projectKey: 'garbage' }));
    expect(res.statusCode).toBe(200);
  });

  it('a wrong admin key is 401 even next to a valid project key', async () => {
    withProject();
    const res = await handler(event('POST', '/bugs', { key: 'nope', projectKey: PROJECT_KEY, body: validCreate }));
    expect(res.statusCode).toBe(401);
    expect(ddbMock.calls()).toHaveLength(0);
  });
});

describe('request parsing and validation', () => {
  it('400 invalid_json on malformed body', async () => {
    const res = await handler(event('POST', '/bugs', { rawBody: '{"title":' }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body)).toEqual({ error: 'invalid_json' });
  });

  it('400 validation_failed on unknown field', async () => {
    const res = await handler(event('POST', '/bugs', { body: { ...validCreate, hacker: true } }));
    expect(res.statusCode).toBe(400);
    const body = parse(res.body);
    expect(body.error).toBe('validation_failed');
    expect(body.details[0].code).toBe('unrecognized_keys');
  });

  it('400 validation_failed on client-sent id', async () => {
    const res = await handler(event('POST', '/bugs', { body: { ...validCreate, id: ID } }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body).error).toBe('validation_failed');
  });

  it('400 validation_failed on bad enum', async () => {
    const res = await handler(event('POST', '/bugs', { body: { ...validCreate, severity: 'apocalyptic' } }));
    expect(res.statusCode).toBe(400);
    const body = parse(res.body);
    expect(body.error).toBe('validation_failed');
    expect(body.details[0].path).toEqual(['severity']);
  });

  it('400 validation_failed when title is longer than 120 chars', async () => {
    const res = await handler(event('POST', '/bugs', { body: { ...validCreate, title: 'x'.repeat(121) } }));
    expect(res.statusCode).toBe(400);
    const body = parse(res.body);
    expect(body.error).toBe('validation_failed');
    expect(body.details[0].path).toEqual(['title']);
  });

  it('400 validation_failed on bad list filter', async () => {
    const res = await handler(event('GET', '/bugs', { query: { status: 'closed' } }));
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

describe('POST /bugs', () => {
  it('201 with server-set fields and defaults', async () => {
    ddbMock.on(PutCommand).resolves({});
    const res = await handler(event('POST', '/bugs', { body: validCreate }));
    expect(res.statusCode).toBe(201);
    expect(res.headers?.['content-type']).toBe('application/json');
    const item = parse(res.body);
    expect(item).toMatchObject({ ...validCreate, status: 'open', source: 'manual' });
    expect(item.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(item.createdAt).toBe(item.updatedAt);
    expect(new Date(item.createdAt).toISOString()).toBe(item.createdAt);

    const put = ddbMock.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.TableName).toBe('LumaLensReports');
    expect(put.ConditionExpression).toBe('attribute_not_exists(id)');
    expect(put.Item).toEqual(item);
  });

  it('accepts a base64-encoded body', async () => {
    ddbMock.on(PutCommand).resolves({});
    const res = await handler(event('POST', '/bugs', { body: validCreate, base64: true }));
    expect(res.statusCode).toBe(201);
  });
});

describe('GET /bugs', () => {
  it('200 with filter, pagination and newest-first sort', async () => {
    ddbMock
      .on(ScanCommand)
      .resolvesOnce({ Items: [{ id: 'a', createdAt: '2026-01-01T00:00:00.000Z' }], LastEvaluatedKey: { id: 'a' } })
      .resolvesOnce({ Items: [{ id: 'b', createdAt: '2026-02-01T00:00:00.000Z' }] });

    const res = await handler(event('GET', '/bugs', { query: { status: 'open', buildVersion: '0.3.1' } }));
    expect(res.statusCode).toBe(200);
    const body = parse(res.body);
    expect(body.count).toBe(2);
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(['b', 'a']);

    const scans = ddbMock.commandCalls(ScanCommand);
    expect(scans).toHaveLength(2);
    const first = scans[0]!.args[0].input;
    expect(first.FilterExpression).toBe('#status = :status AND #buildVersion = :buildVersion');
    expect(first.ExpressionAttributeValues).toEqual({ ':status': 'open', ':buildVersion': '0.3.1' });
    expect(scans[1]!.args[0].input.ExclusiveStartKey).toEqual({ id: 'a' });
  });
});

describe('GET /bugs/{id}', () => {
  it('200 when found', async () => {
    ddbMock.on(GetCommand).resolves({ Item: { id: ID, title: 't' } });
    const res = await handler(event('GET', `/bugs/${ID}`));
    expect(res.statusCode).toBe(200);
    expect(parse(res.body).id).toBe(ID);
  });

  it('404 when missing', async () => {
    ddbMock.on(GetCommand).resolves({});
    const res = await handler(event('GET', `/bugs/${ID}`));
    expect(res.statusCode).toBe(404);
    expect(parse(res.body)).toEqual({ error: 'not_found' });
  });
});

describe('PUT /bugs/{id}', () => {
  it('200 with the updated item', async () => {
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
    const keys = { screenshotKey: `screenshots/${ID}.png`, logKey: `logs/${ID}.txt` };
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
    const res = await handler(event('POST', '/uploads', { body }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body).error).toBe('validation_failed');
    expect(ddbMock.calls()).toHaveLength(0);
  });

  it('400 invalid_json on malformed body', async () => {
    const res = await handler(event('POST', '/uploads', { rawBody: '{' }));
    expect(res.statusCode).toBe(400);
    expect(parse(res.body)).toEqual({ error: 'invalid_json' });
  });

  it('404 not_found when the bug does not exist', async () => {
    ddbMock.on(GetCommand).resolves({});
    const res = await handler(event('POST', '/uploads', { body: { bugId: ID, kind: 'screenshot' } }));
    expect(res.statusCode).toBe(404);
    expect(parse(res.body)).toEqual({ error: 'not_found' });
    expect(ddbMock.commandCalls(GetCommand)[0]!.args[0].input.Key).toEqual({ id: ID });
  });

  it.each([
    ['screenshot', `screenshots/${ID}.png`, 'image/png'],
    ['log', `logs/${ID}.txt`, 'text/plain'],
  ])('201 with a presigned PUT URL for a %s', async (kind, key, contentType) => {
    ddbMock.on(GetCommand).resolves({ Item: { id: ID } });
    const res = await handler(event('POST', '/uploads', { body: { bugId: ID, kind } }));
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

  it('500 internal_error and logs when BUCKET_NAME is missing', async () => {
    delete process.env.BUCKET_NAME;
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    ddbMock.on(GetCommand).resolves({ Item: { id: ID } });
    const res = await handler(event('POST', '/uploads', { body: { bugId: ID, kind: 'log' } }));
    expect(res.statusCode).toBe(500);
    expect(parse(res.body)).toEqual({ error: 'internal_error' });
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('BUCKET_NAME'));
  });

  it('404 on GET /uploads', async () => {
    const res = await handler(event('GET', '/uploads'));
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
    ddbMock.on(GetCommand).rejects(new Error('boom'));
    const res = await handler(event('GET', `/bugs/${ID}`));
    expect(res.statusCode).toBe(500);
    expect(parse(res.body)).toEqual({ error: 'internal_error' });
    expect(spy).toHaveBeenCalled();
  });
});
