import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb';
import type { ZodType } from 'zod';
import { authenticate, generateProjectKey, projectKeyMayCall, safeEqual, type Caller } from './auth.js';
import {
  dummyPasswordHash,
  hashPassword,
  issueSession,
  publicUser,
  verifyPassword,
  type UserRecord,
} from './users.js';
import {
  badRequest,
  conflict,
  created,
  error as apiError,
  forbidden,
  internalError,
  noContent,
  notFound,
  ok,
  unauthorized,
  type HttpResponse,
} from './http.js';
import {
  BugAttachmentUpdate,
  BugReportCreate,
  BugReportUpdate,
  ProjectBugsQuery,
  ProjectCreate,
  ProjectUpdate,
  DownloadRequest,
  LoginRequest,
  RegisterRequest,
  UploadRequest,
  type ProjectRecord,
  type UploadKind,
} from './validation.js';

/** Minimal subset of the payload v2.0 event (sent by both Lambda Function URLs and API Gateway HTTP APIs) that we use. */
export interface HttpApiEvent {
  rawPath?: string;
  headers?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
  requestContext?: { http?: { method?: string }; stage?: string };
}

const LIST_CAP = 500;

/**
 * Made once per execution environment, at cold start. Every response carries it as
 * `x-lumalens-instance`, so a test can see that a restart really started a fresh Lambda
 * environment (and that the data it then reads came from DynamoDB, not from memory).
 */
export const INSTANCE_ID = randomUUID().slice(0, 8);
const INSTANCE_STARTED_AT = new Date().toISOString();
console.log(JSON.stringify({ event: 'cold_start', instance: INSTANCE_ID, startedAt: INSTANCE_STARTED_AT }));

/** GSI on the reports table: partition key projectId, sort key createdAt. */
const PROJECT_INDEX = 'byProject';

/** Lifetime of a presigned upload URL, in seconds. */
export const UPLOAD_URL_TTL = 300;

const UPLOAD_TARGETS: Record<UploadKind, { prefix: string; ext: string; contentType: string }> = {
  screenshot: { prefix: 'screenshots/', ext: '.png', contentType: 'image/png' },
  log: { prefix: 'logs/', ext: '.txt', contentType: 'text/plain' },
};

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

// WHEN_REQUIRED: by default the SDK adds a CRC32 checksum of the (empty) request body to
// presigned PutObject URLs, so S3 would reject the client's real upload with BadDigest.
const s3 = new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED' });

const tableName = (): string => {
  const name = process.env.TABLE_NAME;
  if (!name) throw new Error('TABLE_NAME env var is not set');
  return name;
};

const projectsTableName = (): string => {
  const name = process.env.PROJECTS_TABLE_NAME;
  if (!name) throw new Error('PROJECTS_TABLE_NAME env var is not set');
  return name;
};

const usersTableName = (): string => {
  const name = process.env.USERS_TABLE_NAME;
  if (!name) throw new Error('USERS_TABLE_NAME env var is not set');
  return name;
};

/**
 * Project row for key checks. Strongly consistent so a rotated key stops working at once.
 */
async function loadProject(id: string): Promise<ProjectRecord | undefined> {
  const res = await ddb.send(new GetCommand({
    TableName: projectsTableName(),
    Key: { id },
    ConsistentRead: true,
  }));
  return res.Item as ProjectRecord | undefined;
}

class InvalidJson extends Error {}

class ValidationFailed extends Error {
  constructor(readonly issues: unknown[]) {
    super('validation_failed');
  }
}

function validate<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ValidationFailed(result.error.issues);
  return result.data;
}

function parseBody(event: HttpApiEvent): unknown {
  const raw = event.isBase64Encoded && event.body
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : (event.body ?? '');
  try {
    return JSON.parse(raw);
  } catch {
    throw new InvalidJson();
  }
}

function isConditionalCheckFailed(err: unknown): boolean {
  return err instanceof Error && err.name === 'ConditionalCheckFailedException';
}

/** Path relative to the stage (handles both $default and named stages). */
function routePath(event: HttpApiEvent): string {
  let path = event.rawPath ?? '/';
  const stage = event.requestContext?.stage;
  if (stage && stage !== '$default' && (path === `/${stage}` || path.startsWith(`/${stage}/`))) {
    path = path.slice(stage.length + 1) || '/';
  }
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

// ---- Bugs ----------------------------------------------------------------

/**
 * POST /bugs with a project key. The bug gets the key's projectId, then the project's report
 * stats move forward. The two writes aren't atomic: if the stats update fails the report is
 * still saved (it matters more than the counter), and the failure is logged.
 */
async function createBug(input: BugReportCreate, project: ProjectRecord): Promise<HttpResponse> {
  const now = new Date().toISOString();
  const item = { ...input, id: randomUUID(), projectId: project.id, createdAt: now, updatedAt: now };
  await ddb.send(new PutCommand({
    TableName: tableName(),
    Item: item,
    ConditionExpression: 'attribute_not_exists(id)',
  }));
  try {
    await ddb.send(new UpdateCommand({
      TableName: projectsTableName(),
      Key: { id: project.id },
      UpdateExpression: 'SET lastReportAt = :now, lastBuildVersion = :build ADD reportCount :one',
      ConditionExpression: 'attribute_exists(id)',
      ExpressionAttributeValues: { ':now': now, ':build': input.buildVersion, ':one': 1 },
    }));
  } catch (err) {
    console.error(`Saved bug ${item.id} but could not update stats of project ${project.id}`, err);
  }
  return created(item);
}

/** GET /projects/{id}/bugs: Query on the byProject GSI, newest first, filters applied server side. */
async function listProjectBugs(projectId: string, filters: ProjectBugsQuery): Promise<HttpResponse> {
  const exists = await ddb.send(new GetCommand({
    TableName: projectsTableName(),
    Key: { id: projectId },
    ProjectionExpression: 'id',
  }));
  if (!exists.Item) return notFound();

  const names: Record<string, string> = { '#projectId': 'projectId' };
  const values: Record<string, unknown> = { ':projectId': projectId };
  const clauses: string[] = [];
  for (const [field, value] of Object.entries(filters)) {
    if (value === undefined) continue;
    clauses.push(`#${field} = :${field}`);
    names[`#${field}`] = field;
    values[`:${field}`] = value;
  }

  const base: QueryCommandInput = {
    TableName: tableName(),
    IndexName: PROJECT_INDEX,
    KeyConditionExpression: '#projectId = :projectId',
    ScanIndexForward: false,
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  };
  if (clauses.length > 0) base.FilterExpression = clauses.join(' AND ');

  // A FilterExpression is applied after each page is read, so keep paging until the cap is full.
  const items: Record<string, unknown>[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await ddb.send(new QueryCommand({ ...base, ExclusiveStartKey: startKey }));
    items.push(...(page.Items ?? []));
    startKey = page.LastEvaluatedKey;
  } while (startKey && items.length < LIST_CAP);

  const capped = items.slice(0, LIST_CAP);
  return ok({ items: capped, count: capped.length });
}

async function getBug(id: string): Promise<HttpResponse> {
  const res = await ddb.send(new GetCommand({ TableName: tableName(), Key: { id } }));
  return res.Item ? ok(res.Item) : notFound();
}

/**
 * PUT /bugs/{id}. With `projectId` (project-key caller) the update only applies to a bug of that
 * project; a bug of another project is reported as 404, exactly like a missing one.
 */
async function updateBug(id: string, changes: BugReportUpdate, projectId?: string): Promise<HttpResponse> {
  const fields = { ...changes, updatedAt: new Date().toISOString() };
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const sets = Object.entries(fields).map(([key, value]) => {
    names[`#${key}`] = key;
    values[`:${key}`] = value;
    return `#${key} = :${key}`;
  });
  let condition = 'attribute_exists(id)';
  if (projectId !== undefined) {
    condition += ' AND #projectId = :projectId';
    names['#projectId'] = 'projectId';
    values[':projectId'] = projectId;
  }
  try {
    const res = await ddb.send(new UpdateCommand({
      TableName: tableName(),
      Key: { id },
      UpdateExpression: `SET ${sets.join(', ')}`,
      ConditionExpression: condition,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ReturnValues: 'ALL_NEW',
    }));
    return ok(res.Attributes);
  } catch (err) {
    if (isConditionalCheckFailed(err)) return notFound();
    throw err;
  }
}

async function deleteBug(id: string): Promise<HttpResponse> {
  try {
    await ddb.send(new DeleteCommand({
      TableName: tableName(),
      Key: { id },
      ConditionExpression: 'attribute_exists(id)',
    }));
    return noContent();
  } catch (err) {
    if (isConditionalCheckFailed(err)) return notFound();
    throw err;
  }
}

// ---- Projects ------------------------------------------------------------

/** A project as the API returns it: everything except keyHash. */
function publicProject(record: Record<string, unknown>): Omit<ProjectRecord, 'keyHash'> {
  const { keyHash: _keyHash, ...rest } = record as unknown as ProjectRecord;
  return rest;
}

/** POST /projects. The full key is in this response only; the table keeps its hash. */
async function createProject(input: ProjectCreate): Promise<HttpResponse> {
  const now = new Date().toISOString();
  const id = randomUUID();
  const { key, keyHash, keyHint } = generateProjectKey(id);
  const record: ProjectRecord = {
    ...input,
    id,
    keyHash,
    keyHint,
    reportCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  await ddb.send(new PutCommand({
    TableName: projectsTableName(),
    Item: record,
    ConditionExpression: 'attribute_not_exists(id)',
  }));
  return created({ project: publicProject(record as unknown as Record<string, unknown>), projectKey: key });
}

/**
 * GET /projects: projects with the most recent report first; projects that never got a report
 * come after them, newest created first.
 */
async function listProjects(): Promise<HttpResponse> {
  const items: Record<string, unknown>[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await ddb.send(new ScanCommand({ TableName: projectsTableName(), ExclusiveStartKey: startKey }));
    items.push(...(page.Items ?? []));
    startKey = page.LastEvaluatedKey;
  } while (startKey);

  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  items.sort((a, b) =>
    str(b.lastReportAt).localeCompare(str(a.lastReportAt)) || str(b.createdAt).localeCompare(str(a.createdAt)));
  const projects = items.map(publicProject);
  return ok({ items: projects, count: projects.length });
}

async function getProject(id: string): Promise<HttpResponse> {
  const res = await ddb.send(new GetCommand({ TableName: projectsTableName(), Key: { id } }));
  return res.Item ? ok(publicProject(res.Item)) : notFound();
}

/** Sets fields on an existing project and returns it, or 404 if it doesn't exist. */
async function setProjectFields(id: string, fields: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const sets = Object.entries({ ...fields, updatedAt: new Date().toISOString() }).map(([key, value]) => {
    names[`#${key}`] = key;
    values[`:${key}`] = value;
    return `#${key} = :${key}`;
  });
  try {
    const res = await ddb.send(new UpdateCommand({
      TableName: projectsTableName(),
      Key: { id },
      UpdateExpression: `SET ${sets.join(', ')}`,
      ConditionExpression: 'attribute_exists(id)',
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ReturnValues: 'ALL_NEW',
    }));
    return res.Attributes ?? null;
  } catch (err) {
    if (isConditionalCheckFailed(err)) return null;
    throw err;
  }
}

async function updateProject(id: string, changes: ProjectUpdate): Promise<HttpResponse> {
  const updated = await setProjectFields(id, changes);
  return updated ? ok(publicProject(updated)) : notFound();
}

/**
 * POST /projects/{id}/key. Replaces the stored hash, so the old key fails on its next request
 * (auth reads the project with a consistent read).
 */
async function rotateProjectKey(id: string): Promise<HttpResponse> {
  const { key, keyHash, keyHint } = generateProjectKey(id);
  const updated = await setProjectFields(id, { keyHash, keyHint });
  return updated ? created({ projectKey: key }) : notFound();
}

/**
 * DELETE /projects/{id}. No cascade: a project that still has bugs is 409 project_not_empty,
 * and its bugs have to be deleted first.
 *
 * Not airtight: the byProject GSI is eventually consistent, and a report can arrive between the
 * check and the delete. Such a bug keeps its projectId and is still readable via GET /bugs/{id};
 * its project's stats update fails (the project is gone) and is logged by createBug.
 */
async function deleteProject(id: string): Promise<HttpResponse> {
  const exists = await ddb.send(new GetCommand({
    TableName: projectsTableName(),
    Key: { id },
    ProjectionExpression: 'id',
  }));
  if (!exists.Item) return notFound();

  const bugs = await ddb.send(new QueryCommand({
    TableName: tableName(),
    IndexName: PROJECT_INDEX,
    KeyConditionExpression: '#projectId = :projectId',
    ExpressionAttributeNames: { '#projectId': 'projectId' },
    ExpressionAttributeValues: { ':projectId': id },
    ProjectionExpression: 'id',
    Limit: 1,
  }));
  if ((bugs.Items?.length ?? 0) > 0) return conflict('project_not_empty');

  try {
    await ddb.send(new DeleteCommand({
      TableName: projectsTableName(),
      Key: { id },
      ConditionExpression: 'attribute_exists(id)',
    }));
    return noContent();
  } catch (err) {
    if (isConditionalCheckFailed(err)) return notFound();
    throw err;
  }
}

// ---- Uploads -------------------------------------------------------------

/** S3 key of a bug's screenshot or log: `<prefix><projectId>/<bugId><ext>`. */
export function uploadKey(kind: UploadKind, projectId: string, bugId: string): string {
  const { prefix, ext } = UPLOAD_TARGETS[kind];
  return `${prefix}${projectId}/${bugId}${ext}`;
}

/**
 * A project key may only attach the exact S3 keys POST /uploads gives for that bug, so it can't
 * point a report at another project's (or another bug's) file.
 */
function attachmentKeyIssues(changes: BugAttachmentUpdate, projectId: string, bugId: string): unknown[] {
  const issues: unknown[] = [];
  const check = (field: 'screenshotKey' | 'logKey', kind: UploadKind) => {
    const value = changes[field];
    if (value !== undefined && value !== uploadKey(kind, projectId, bugId)) {
      issues.push({ code: 'custom', path: [field], message: 'Must be the key POST /uploads returned for this bug' });
    }
  };
  check('screenshotKey', 'screenshot');
  check('logKey', 'log');
  return issues;
}

/**
 * Presigns a PutObject URL for a bug's screenshot or log. The client PUTs the file straight
 * to S3 with the returned Content-Type, then stores `key` on the report via PUT /bugs/{id}.
 * A project key only gets URLs for its own project's bugs; any other bug is 404.
 */
async function createUpload({ bugId, kind }: UploadRequest, caller: Caller): Promise<HttpResponse> {
  const bucket = process.env.BUCKET_NAME;
  if (!bucket) {
    console.error('BUCKET_NAME env var is not set; cannot presign uploads');
    return internalError();
  }

  const res = await ddb.send(new GetCommand({
    TableName: tableName(),
    Key: { id: bugId },
    ProjectionExpression: 'id, projectId',
  }));
  const projectId = res.Item?.projectId as string | undefined;
  // A bug without a projectId predates projects and has no place in the S3 layout.
  if (!projectId) return notFound();
  if (caller.kind === 'project' && projectId !== caller.project.id) return notFound();

  const { contentType } = UPLOAD_TARGETS[kind];
  const key = uploadKey(kind, projectId, bugId);
  const uploadUrl = await getSignedUrl(
    s3,
    new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
    // Sign Content-Type as a header (not a hoisted query param): a PUT with any other type fails.
    { expiresIn: UPLOAD_URL_TTL, signableHeaders: new Set(['content-type']) },
  );
  return created({ uploadUrl, key, contentType, expiresIn: UPLOAD_URL_TTL });
}

// ---- Downloads -----------------------------------------------------------

/**
 * Admin only (a project key gets 403 from the router). Presigns a GetObject URL for the
 * screenshot or log stored on a bug, so the dashboard can show it. The key comes from the bug
 * item, never from the request, and a bug without that file attached is 404. Only `host` is
 * signed, so an <img src> or a plain fetch() can use the URL.
 */
async function createDownload({ bugId, kind }: DownloadRequest): Promise<HttpResponse> {
  const bucket = process.env.BUCKET_NAME;
  if (!bucket) {
    console.error('BUCKET_NAME env var is not set; cannot presign downloads');
    return internalError();
  }

  const res = await ddb.send(new GetCommand({
    TableName: tableName(),
    Key: { id: bugId },
    ProjectionExpression: 'id, screenshotKey, logKey',
  }));
  const key = res.Item?.[kind === 'screenshot' ? 'screenshotKey' : 'logKey'];
  if (typeof key !== 'string' || key === '') return notFound();

  const downloadUrl = await getSignedUrl(
    s3,
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    { expiresIn: UPLOAD_URL_TTL },
  );
  return ok({ downloadUrl, key, contentType: UPLOAD_TARGETS[kind].contentType, expiresIn: UPLOAD_URL_TTL });
}

// ---- Accounts ------------------------------------------------------------

/**
 * POST /auth/register (no key). Needs the team's invite code (LUMALENS_INVITE_CODE): without it
 * configured, registration is closed. The email is the table's key, so a second account with the
 * same email fails the conditional put (409).
 */
async function register(input: RegisterRequest): Promise<HttpResponse> {
  const invite = process.env.LUMALENS_INVITE_CODE;
  if (!invite) return apiError(403, 'registration_closed');
  if (!safeEqual(input.inviteCode, invite)) return apiError(403, 'invalid_invite');

  const user: UserRecord = {
    email: input.email,
    id: randomUUID(),
    name: input.name,
    passwordHash: await hashPassword(input.password),
    createdAt: new Date().toISOString(),
  };
  const session = issueSession(publicUser(user));
  if (!session) {
    console.error('LUMALENS_ADMIN_KEY env var is not set; cannot sign sessions');
    return internalError();
  }
  try {
    await ddb.send(new PutCommand({
      TableName: usersTableName(),
      Item: user,
      ConditionExpression: 'attribute_not_exists(email)',
    }));
  } catch (err) {
    if (isConditionalCheckFailed(err)) return conflict('email_taken');
    throw err;
  }
  console.log(JSON.stringify({ event: 'user_registered', userId: user.id }));
  return created({ user: publicUser(user), ...session });
}

/**
 * POST /auth/login (no key). An unknown email and a wrong password both answer 401
 * invalid_credentials, and both run scrypt, so the answer doesn't tell which emails exist.
 */
async function login(input: LoginRequest): Promise<HttpResponse> {
  const res = await ddb.send(new GetCommand({
    TableName: usersTableName(),
    Key: { email: input.email },
    ConsistentRead: true,
  }));
  const user = res.Item as UserRecord | undefined;
  const passwordOk = await verifyPassword(input.password, user?.passwordHash ?? await dummyPasswordHash());
  if (!user || !passwordOk) {
    console.log(JSON.stringify({ event: 'login_failed' }));
    return apiError(401, 'invalid_credentials');
  }
  const session = issueSession(publicUser(user));
  if (!session) {
    console.error('LUMALENS_ADMIN_KEY env var is not set; cannot sign sessions');
    return internalError();
  }
  return ok({ user: publicUser(user), ...session });
}

// ---- Router --------------------------------------------------------------

async function route(event: HttpApiEvent, caller: Caller): Promise<HttpResponse> {
  const method = (event.requestContext?.http?.method ?? 'GET').toUpperCase();
  const path = routePath(event);

  // A project key is write-only: any route outside its short list is 403, before parsing.
  if (caller.kind === 'project' && !projectKeyMayCall(method, path)) return forbidden();

  if (path === '/auth/me') {
    if (method !== 'GET') return notFound();
    return caller.kind === 'user' ? ok(caller.user) : forbidden();
  }

  if (path === '/bugs') {
    // Only a project key can create a bug: the key is what says which project it belongs to.
    // There is no GET /bugs any more; bugs are listed per project.
    if (method === 'POST') {
      if (caller.kind !== 'project') return forbidden();
      return createBug(validate(BugReportCreate, parseBody(event)), caller.project);
    }
    return notFound();
  }

  if (path === '/uploads') {
    if (method === 'POST') return createUpload(validate(UploadRequest, parseBody(event)), caller);
    return notFound();
  }

  if (path === '/downloads') {
    if (method === 'POST') return createDownload(validate(DownloadRequest, parseBody(event)));
    return notFound();
  }

  if (path === '/projects') {
    if (method === 'POST') return createProject(validate(ProjectCreate, parseBody(event)));
    if (method === 'GET') return listProjects();
    return notFound();
  }

  const projectOne = /^\/projects\/([^/]+)$/.exec(path);
  if (projectOne?.[1]) {
    const id = decodeURIComponent(projectOne[1]);
    if (method === 'GET') return getProject(id);
    if (method === 'PUT') return updateProject(id, validate(ProjectUpdate, parseBody(event)));
    if (method === 'DELETE') return deleteProject(id);
    return notFound();
  }

  const projectKey = /^\/projects\/([^/]+)\/key$/.exec(path);
  if (projectKey?.[1]) {
    if (method === 'POST') return rotateProjectKey(decodeURIComponent(projectKey[1]));
    return notFound();
  }

  const projectBugs = /^\/projects\/([^/]+)\/bugs$/.exec(path);
  if (projectBugs?.[1]) {
    if (method !== 'GET') return notFound();
    const q = event.queryStringParameters ?? {};
    const filters = validate(ProjectBugsQuery, {
      status: q.status,
      buildVersion: q.buildVersion,
      runContext: q.runContext,
    });
    return listProjectBugs(decodeURIComponent(projectBugs[1]), filters);
  }

  const match = /^\/bugs\/([^/]+)$/.exec(path);
  if (match?.[1]) {
    const id = decodeURIComponent(match[1]);
    if (method === 'GET') return getBug(id);
    if (method === 'PUT') {
      if (caller.kind !== 'project') return updateBug(id, validate(BugReportUpdate, parseBody(event)));
      const changes = validate(BugAttachmentUpdate, parseBody(event));
      const issues = attachmentKeyIssues(changes, caller.project.id, id);
      if (issues.length > 0) throw new ValidationFailed(issues);
      return updateBug(id, changes, caller.project.id);
    }
    if (method === 'DELETE') return deleteBug(id);
  }
  return notFound();
}

export async function handler(event: HttpApiEvent): Promise<HttpResponse> {
  const res = await handle(event);
  return { ...res, headers: { ...res.headers, 'x-lumalens-instance': INSTANCE_ID } };
}

async function handle(event: HttpApiEvent): Promise<HttpResponse> {
  try {
    // Signing up and in are the only routes without a key or session.
    const method = (event.requestContext?.http?.method ?? 'GET').toUpperCase();
    const path = routePath(event);
    if (method === 'POST' && path === '/auth/register') return await register(validate(RegisterRequest, parseBody(event)));
    if (method === 'POST' && path === '/auth/login') return await login(validate(LoginRequest, parseBody(event)));

    const caller = await authenticate(event.headers, loadProject);
    if (!caller) return unauthorized();
    return await route(event, caller);
  } catch (err) {
    if (err instanceof InvalidJson) return badRequest('invalid_json');
    if (err instanceof ValidationFailed) return badRequest('validation_failed', err.issues);
    console.error('Unhandled error', err);
    return internalError();
  }
}
