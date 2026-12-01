import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ProjectRecord } from './validation.js';

export const ADMIN_HEADER = 'x-lumalens-admin-key';
export const PROJECT_HEADER = 'x-lumalens-key';

/** Who is calling. A project caller carries the project row its key resolved to. */
export type Caller = { kind: 'admin' } | { kind: 'project'; project: ProjectRecord };

/** Loads a project by id, or undefined if it doesn't exist. Injected so auth stays testable. */
export type ProjectLoader = (id: string) => Promise<ProjectRecord | undefined>;

const KEY_PREFIX = 'llk_';
const SECRET_BYTES = 32;
// llk_<uuid>.<43 base64url chars>; anything else is rejected before touching DynamoDB.
const KEY_PATTERN =
  /^llk_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

const sha256 = (v: string): Buffer => createHash('sha256').update(v, 'utf8').digest();

/** Hex sha256 of a key secret, as stored in `keyHash`. */
export const hashSecret = (secret: string): string => sha256(secret).toString('hex');

/**
 * A new project key. `key` goes to the caller once; only `keyHash` and `keyHint` are stored.
 */
export function generateProjectKey(projectId: string): { key: string; keyHash: string; keyHint: string } {
  const secret = randomBytes(SECRET_BYTES).toString('base64url');
  const key = `${KEY_PREFIX}${projectId}.${secret}`;
  return { key, keyHash: hashSecret(secret), keyHint: key.slice(-4) };
}

/** Splits a project key into its project id and secret, or null if it isn't one. */
export function parseProjectKey(key: string): { projectId: string; secret: string } | null {
  const m = KEY_PATTERN.exec(key);
  return m ? { projectId: m[1]!, secret: m[2]! } : null;
}

/**
 * Constant-time compare of two strings. Both sides are hashed first so the buffers always have
 * equal length (timingSafeEqual requires it) and the length of the expected value isn't leaked.
 */
function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

function isAdmin(provided: string): boolean {
  const expected = process.env.LUMALENS_ADMIN_KEY;
  // Fail closed: with no admin key configured, nobody is admin.
  return !!expected && safeEqual(provided, expected);
}

async function resolveProject(provided: string, load: ProjectLoader): Promise<Caller | null> {
  const parsed = parseProjectKey(provided);
  if (!parsed) return null;
  const project = await load(parsed.projectId);
  if (!project?.keyHash) return null;
  return safeEqual(hashSecret(parsed.secret), project.keyHash) ? { kind: 'project', project } : null;
}

/**
 * Resolves the caller from the request headers, or null (→ 401).
 * If the admin header is present it alone decides, so sending both headers means the admin key
 * wins, and a wrong admin key is a 401 even next to a valid project key.
 */
export async function authenticate(
  headers: Record<string, string | undefined> | undefined,
  load: ProjectLoader,
): Promise<Caller | null> {
  const admin = headers?.[ADMIN_HEADER];
  if (admin !== undefined) return isAdmin(admin) ? { kind: 'admin' } : null;
  const projectKey = headers?.[PROJECT_HEADER];
  if (projectKey !== undefined) return resolveProject(projectKey, load);
  return null;
}

/** Routes a project key may call. Everything else is 403 for a project key. */
export function projectKeyMayCall(method: string, path: string): boolean {
  if (method === 'POST') return path === '/bugs' || path === '/uploads';
  if (method === 'PUT') return /^\/bugs\/[^/]+$/.test(path);
  return false;
}
