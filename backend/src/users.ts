// Dashboard accounts: password hashing and session tokens.
//
// - Passwords are hashed with scrypt (N=2^14, r=8, p=1) and a random 16-byte salt per user.
//   Only `scrypt$<N>$<r>$<p>$<salt>$<hash>` is stored.
// - A session token is `lls_<payload>.<signature>`: the payload is base64url JSON
//   `{ sub, email, name, exp }`, signed with HMAC-SHA256. The signing key is derived from
//   LUMALENS_ADMIN_KEY, so rotating the admin key signs everyone out. Tokens are stateless and
//   expire after SESSION_TTL_SECONDS.
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual, type BinaryLike, type ScryptOptions } from 'node:crypto';

export const SESSION_TTL_SECONDS = 12 * 60 * 60;
const TOKEN_PREFIX = 'lls_';
const TOKEN_PATTERN = /^lls_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/;

const SCRYPT = { N: 16384, r: 8, p: 1 } as const;
const KEY_LEN = 32;

/** A row in LumaLensUsers (partition key `email`, lowercased). passwordHash never leaves the server. */
export interface UserRecord {
  email: string;
  id: string;
  name: string;
  passwordHash: string;
  createdAt: string;
}

/** What the API returns for a user. */
export interface PublicUser {
  id: string;
  email: string;
  name: string;
  createdAt?: string;
}

export const publicUser = (u: UserRecord): PublicUser => ({ id: u.id, email: u.email, name: u.name, createdAt: u.createdAt });

function scrypt(password: BinaryLike, salt: BinaryLike, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, KEY_LEN, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

/** A hash of a password nobody has, compared when the email is unknown so both cases take as long. */
let dummyHash: Promise<string> | undefined;
export const dummyPasswordHash = (): Promise<string> => (dummyHash ??= hashPassword(randomBytes(16).toString('hex')));

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltText, hashText] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashText, 'base64url');
  const actual = await scrypt(password.normalize('NFKC'), Buffer.from(saltText, 'base64url'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** The HMAC key for session tokens, or undefined when there is no admin key (then nobody can sign in). */
function signingKey(): Buffer | undefined {
  const admin = process.env.LUMALENS_ADMIN_KEY;
  if (!admin) return undefined;
  return createHmac('sha256', admin).update('lumalens-session-v1').digest();
}

const sign = (key: Buffer, payload: string): string => createHmac('sha256', key).update(payload).digest('base64url');

export interface SessionClaims {
  sub: string;
  email: string;
  name: string;
  exp: number;
}

/** A signed session token for the user, or undefined when LUMALENS_ADMIN_KEY is not set. */
export function issueSession(user: PublicUser, now = Date.now()): { token: string; expiresAt: string } | undefined {
  const key = signingKey();
  if (!key) return undefined;
  const exp = Math.floor(now / 1000) + SESSION_TTL_SECONDS;
  const claims: SessionClaims = { sub: user.id, email: user.email, name: user.name, exp };
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  return { token: `${TOKEN_PREFIX}${payload}.${sign(key, payload)}`, expiresAt: new Date(exp * 1000).toISOString() };
}

/** The claims of a valid, unexpired token, or null. */
export function verifySession(token: string, now = Date.now()): SessionClaims | null {
  const m = TOKEN_PATTERN.exec(token);
  const key = signingKey();
  if (!m || !key) return null;
  const [, payload, signature] = m as unknown as [string, string, string];
  const expected = Buffer.from(sign(key, payload), 'base64url');
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<SessionClaims>;
    if (typeof claims.sub !== 'string' || typeof claims.email !== 'string' || typeof claims.name !== 'string') return null;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) return null;
    return claims as SessionClaims;
  } catch {
    return null;
  }
}
