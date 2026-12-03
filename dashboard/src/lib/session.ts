// The signed-in session (API URL, session token, user) lives in sessionStorage only: it's gone
// when the tab closes, and it's never written into the code or the build. The token expires on
// the server after 12 hours anyway. The API URL alone is also kept in localStorage, so the next
// sign-in doesn't ask for it (unless it comes from VITE_LUMALENS_API_URL, see config.ts).
import type { User } from '../types';

const SESSION_KEY = 'lumalens.session';
const URL_KEY = 'lumalens.apiUrl';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface Session {
  apiUrl: string;
  token: string;
  user: User;
  expiresAt: string;
}

/** The stored session, or null if there is none, it's unreadable, or it has expired. */
export function loadSession(session: KeyValueStore, now = Date.now()): Session | null {
  try {
    const raw = session.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Partial<Session>;
    const valid = typeof s.apiUrl === 'string' && !!s.apiUrl
      && typeof s.token === 'string' && !!s.token
      && typeof s.user?.email === 'string' && typeof s.user.name === 'string'
      && typeof s.expiresAt === 'string' && Date.parse(s.expiresAt) > now;
    return valid ? (s as Session) : null;
  } catch {
    // Unreadable or blocked storage: sign in again.
    return null;
  }
}

export function saveSession(session: KeyValueStore, local: KeyValueStore, value: Session): void {
  try {
    session.setItem(SESSION_KEY, JSON.stringify(value));
    local.setItem(URL_KEY, value.apiUrl);
  } catch {
    // Storage blocked (private mode): the app still works until the page reloads.
  }
}

export function clearSession(session: KeyValueStore): void {
  try {
    session.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}

export function rememberedUrl(local: KeyValueStore): string {
  try {
    return local.getItem(URL_KEY) ?? '';
  } catch {
    return '';
  }
}

/** Normalises what a person pastes: trims, drops trailing slashes, requires http(s). */
export function normalizeApiUrl(input: string): string | null {
  const trimmed = input.trim().replace(/\/+$/, '');
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return trimmed;
  } catch {
    return null;
  }
}
