import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticate } from '../src/auth.js';
import { handler, type HttpApiEvent } from '../src/handler.js';
import {
  hashPassword, issueSession, SESSION_TTL_SECONDS, verifyPassword, verifySession, type UserRecord,
} from '../src/users.js';

const ADMIN = 'test-admin-key';
const INVITE = 'team-invite-code';
const USERS = 'LumaLensUsers';
const ID = '11111111-2222-4333-8444-555555555555';
const ddbMock = mockClient(DynamoDBDocumentClient);

function event(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): HttpApiEvent {
  return {
    rawPath: path,
    headers: opts.headers ?? {},
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    isBase64Encoded: false,
    requestContext: { http: { method }, stage: '$default' },
  };
}

const parse = (body: string | undefined) => JSON.parse(body ?? '');
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const conditionalFailed = () =>
  new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} });

const registration = { name: 'Akio', email: ' Akio@Example.com ', password: 'correct horse', inviteCode: INVITE };

beforeEach(() => {
  ddbMock.reset();
  process.env.LUMALENS_ADMIN_KEY = ADMIN;
  process.env.LUMALENS_INVITE_CODE = INVITE;
  process.env.USERS_TABLE_NAME = USERS;
  process.env.TABLE_NAME = 'LumaLensReports';
  process.env.PROJECTS_TABLE_NAME = 'LumaLensProjects';
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('passwords', () => {
  it('hashes with scrypt and a random salt, and verifies only the right password', async () => {
    const a = await hashPassword('correct horse');
    const b = await hashPassword('correct horse');
    expect(a).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('correct horse');
    expect(await verifyPassword('correct horse', a)).toBe(true);
    expect(await verifyPassword('correct horse!', a)).toBe(false);
    expect(await verifyPassword('correct horse', 'plain')).toBe(false);
  });
});

describe('session tokens', () => {
  const user = { id: ID, email: 'akio@example.com', name: 'Akio' };

  it('round-trips the claims and expires after the TTL', () => {
    const now = Date.UTC(2026, 11, 3);
    const s = issueSession(user, now)!;
    expect(s.token).toMatch(/^lls_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(s.expiresAt).toBe(new Date(now + SESSION_TTL_SECONDS * 1000).toISOString());
    expect(verifySession(s.token, now)).toMatchObject({ sub: ID, email: 'akio@example.com', name: 'Akio' });
    expect(verifySession(s.token, now + SESSION_TTL_SECONDS * 1000)).toBeNull();
  });

  it('rejects a changed payload, a changed signature, and tokens after the admin key rotates', () => {
    const s = issueSession(user)!;
    const [payload, sig] = s.token.slice(4).split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ sub: 'x', email: 'x', name: 'x', exp: 9e9 })).toString('base64url');
    expect(verifySession(`lls_${forged}.${sig}`)).toBeNull();
    expect(verifySession(`lls_${payload}.${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`)).toBeNull();
    process.env.LUMALENS_ADMIN_KEY = 'rotated';
    expect(verifySession(s.token)).toBeNull();
  });

  it('cannot be issued or checked without an admin key (fails closed)', () => {
    const s = issueSession(user)!;
    delete process.env.LUMALENS_ADMIN_KEY;
    expect(issueSession(user)).toBeUndefined();
    expect(verifySession(s.token)).toBeNull();
  });

  it('authenticates a Bearer token as a user, and a bad one as nobody', async () => {
    const s = issueSession(user)!;
    const load = vi.fn();
    expect(await authenticate(bearer(s.token), load)).toEqual({ kind: 'user', user });
    expect(await authenticate({ authorization: `bearer  ${s.token}` }, load)).toEqual({ kind: 'user', user });
    expect(await authenticate({ authorization: s.token }, load)).toBeNull();
    expect(await authenticate(bearer('lls_nope.nope'), load)).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });
});

describe('POST /auth/register', () => {
  it('201 with the user and a session; stores a lowercased email and only a password hash', async () => {
    ddbMock.on(PutCommand).resolves({});
    const res = await handler(event('POST', '/auth/register', { body: registration }));
    expect(res.statusCode).toBe(201);
    const body = parse(res.body);
    expect(body.user).toMatchObject({ email: 'akio@example.com', name: 'Akio' });
    expect(body.user.passwordHash).toBeUndefined();
    expect(verifySession(body.token)?.email).toBe('akio@example.com');

    const put = ddbMock.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.TableName).toBe(USERS);
    expect(put.ConditionExpression).toBe('attribute_not_exists(email)');
    const item = put.Item as UserRecord;
    expect(item.email).toBe('akio@example.com');
    expect(JSON.stringify(item)).not.toContain('correct horse');
    expect(await verifyPassword('correct horse', item.passwordHash)).toBe(true);
  });

  it('403 invalid_invite with a wrong invite code, and nothing is stored', async () => {
    const res = await handler(event('POST', '/auth/register', { body: { ...registration, inviteCode: 'guess' } }));
    expect(res.statusCode).toBe(403);
    expect(parse(res.body)).toEqual({ error: 'invalid_invite' });
    expect(ddbMock.calls()).toHaveLength(0);
  });

  it('403 registration_closed when no invite code is configured', async () => {
    delete process.env.LUMALENS_INVITE_CODE;
    const res = await handler(event('POST', '/auth/register', { body: registration }));
    expect(parse(res.body)).toEqual({ error: 'registration_closed' });
  });

  it('409 email_taken for an email that already has an account', async () => {
    ddbMock.on(PutCommand).rejects(conditionalFailed());
    const res = await handler(event('POST', '/auth/register', { body: registration }));
    expect(res.statusCode).toBe(409);
    expect(parse(res.body)).toEqual({ error: 'email_taken' });
  });

  it('400 for a short password, a bad email or an unknown field', async () => {
    for (const body of [
      { ...registration, password: 'short' },
      { ...registration, email: 'not-an-email' },
      { ...registration, role: 'admin' },
    ]) {
      const res = await handler(event('POST', '/auth/register', { body }));
      expect(res.statusCode).toBe(400);
    }
    expect(ddbMock.calls()).toHaveLength(0);
  });
});

describe('POST /auth/login', () => {
  let stored: UserRecord;
  beforeEach(async () => {
    stored = {
      email: 'akio@example.com', id: ID, name: 'Akio', passwordHash: await hashPassword('correct horse'), createdAt: '2026-12-01T00:00:00.000Z',
    };
  });

  it('200 with a session for the right password (email is case-insensitive)', async () => {
    ddbMock.on(GetCommand, { TableName: USERS, Key: { email: 'akio@example.com' } }).resolves({ Item: stored });
    const res = await handler(event('POST', '/auth/login', { body: { email: 'AKIO@example.com', password: 'correct horse' } }));
    expect(res.statusCode).toBe(200);
    const body = parse(res.body);
    expect(body.user).toEqual({ id: ID, email: 'akio@example.com', name: 'Akio', createdAt: stored.createdAt });
    expect(verifySession(body.token)?.sub).toBe(ID);
    expect(ddbMock.commandCalls(GetCommand)[0]!.args[0].input.ConsistentRead).toBe(true);
  });

  it('the same 401 invalid_credentials for a wrong password and an unknown email', async () => {
    ddbMock.on(GetCommand, { TableName: USERS, Key: { email: 'akio@example.com' } }).resolves({ Item: stored });
    ddbMock.on(GetCommand, { TableName: USERS, Key: { email: 'nobody@example.com' } }).resolves({});
    const wrong = await handler(event('POST', '/auth/login', { body: { email: 'akio@example.com', password: 'wrong password' } }));
    const unknown = await handler(event('POST', '/auth/login', { body: { email: 'nobody@example.com', password: 'correct horse' } }));
    for (const res of [wrong, unknown]) {
      expect(res.statusCode).toBe(401);
      expect(parse(res.body)).toEqual({ error: 'invalid_credentials' });
    }
  });
});

describe('a signed-in user', () => {
  const user = { id: ID, email: 'akio@example.com', name: 'Akio' };

  it('GET /auth/me returns the user; with the admin key it is 403; without anything 401', async () => {
    const { token } = issueSession(user)!;
    const me = await handler(event('GET', '/auth/me', { headers: bearer(token) }));
    expect(me.statusCode).toBe(200);
    expect(parse(me.body)).toEqual(user);
    expect((await handler(event('GET', '/auth/me', { headers: { 'x-lumalens-admin-key': ADMIN } }))).statusCode).toBe(403);
    expect((await handler(event('GET', '/auth/me'))).statusCode).toBe(401);
  });

  it('can do what the admin key does: list projects and triage a bug', async () => {
    const { token } = issueSession(user)!;
    ddbMock.on(ScanCommand).resolves({ Items: [] });
    ddbMock.on(UpdateCommand).resolves({ Attributes: { id: ID, status: 'fixed' } });
    const list = await handler(event('GET', '/projects', { headers: bearer(token) }));
    expect(list.statusCode).toBe(200);
    const put = await handler(event('PUT', `/bugs/${ID}`, { headers: bearer(token), body: { status: 'fixed' } }));
    expect(put.statusCode).toBe(200);
  });

  it('cannot create bugs (only a project key says which project a bug belongs to)', async () => {
    const { token } = issueSession(user)!;
    const res = await handler(event('POST', '/bugs', {
      headers: bearer(token),
      body: { title: 'x', severity: 'low', engine: 'unity', runContext: 'build', buildVersion: '1', platform: 'windows' },
    }));
    expect(res.statusCode).toBe(403);
  });

  it('is signed out by an expired or forged token (401)', async () => {
    const old = issueSession(user, Date.now() - (SESSION_TTL_SECONDS + 60) * 1000)!;
    expect((await handler(event('GET', '/projects', { headers: bearer(old.token) }))).statusCode).toBe(401);
    expect((await handler(event('GET', '/projects', { headers: bearer('lls_e30.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA') }))).statusCode).toBe(401);
  });
});
