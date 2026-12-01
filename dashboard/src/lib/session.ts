// The connection (API URL + admin key) lives in sessionStorage only: it's gone when the tab
// closes, and it's never written into the code or the build. The URL alone is also kept in
// localStorage, so the next session only asks for the key.
import type { ApiConfig } from '../api';

const SESSION_KEY = 'lumalens.connection';
const URL_KEY = 'lumalens.apiUrl';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function loadConnection(session: KeyValueStore): ApiConfig | null {
  try {
    const raw = session.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ApiConfig>;
    if (typeof parsed.apiUrl === 'string' && typeof parsed.adminKey === 'string' && parsed.apiUrl && parsed.adminKey) {
      return { apiUrl: parsed.apiUrl, adminKey: parsed.adminKey };
    }
  } catch {
    // Unreadable or blocked storage: ask again.
  }
  return null;
}

export function saveConnection(session: KeyValueStore, local: KeyValueStore, config: ApiConfig): void {
  try {
    session.setItem(SESSION_KEY, JSON.stringify(config));
    local.setItem(URL_KEY, config.apiUrl);
  } catch {
    // Storage blocked (private mode): the app still works until the page reloads.
  }
}

export function clearConnection(session: KeyValueStore): void {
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
