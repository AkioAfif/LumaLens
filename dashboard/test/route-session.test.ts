import { describe, expect, it } from 'vitest';
import { href, parseRoute, type Route } from '../src/lib/route';
import {
  clearSession, loadSession, normalizeApiUrl, rememberedUrl, saveSession, type KeyValueStore, type Session,
} from '../src/lib/session';

describe('routes', () => {
  const routes: Route[] = [
    { name: 'home' },
    { name: 'login' },
    { name: 'register' },
    { name: 'projects' },
    { name: 'project', projectId: '99999999-8888-4777-8666-555555555555' },
    { name: 'bug', bugId: '11111111-2222-4333-8444-555555555555' },
    { name: 'compare', leftId: 'a1', rightId: 'b2' },
  ];

  it.each(routes)('round-trips %o through href and parseRoute', (route) => {
    expect(parseRoute(href(route))).toEqual(route);
  });

  it('falls back to home for empty, unknown or unsafe hashes', () => {
    for (const hash of ['', '#', '#/', '#/nope', '#/bugs/', '#/bugs/a/b', '#/bugs/<script>']) {
      expect(parseRoute(hash)).toEqual({ name: 'home' });
    }
  });

  it('ignores a trailing slash', () => {
    expect(parseRoute('#/bugs/abc/')).toEqual({ name: 'bug', bugId: 'abc' });
  });
});

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

describe('session', () => {
  const NOW = Date.UTC(2026, 11, 3, 12);
  const value: Session = {
    apiUrl: 'https://api.test',
    token: 'lls_payload.signature',
    user: { id: 'u1', email: 'akio@example.com', name: 'Akio' },
    expiresAt: new Date(NOW + 60_000).toISOString(),
  };

  it('keeps the token in session storage and only the URL in local storage', () => {
    const session = memoryStore();
    const local = memoryStore();
    saveSession(session, local, value);
    expect(loadSession(session, NOW)).toEqual(value);
    expect(rememberedUrl(local)).toBe('https://api.test');
    expect([...local.data.values()].join()).not.toContain('lls_');
    clearSession(session);
    expect(loadSession(session, NOW)).toBeNull();
    expect(rememberedUrl(local)).toBe('https://api.test');
  });

  it('treats an expired session as signed out', () => {
    const session = memoryStore();
    saveSession(session, memoryStore(), value);
    expect(loadSession(session, NOW + 60_000)).toBeNull();
  });

  it('treats corrupt or incomplete data as signed out', () => {
    const session = memoryStore();
    session.setItem('lumalens.session', '{not json');
    expect(loadSession(session, NOW)).toBeNull();
    session.setItem('lumalens.session', JSON.stringify({ ...value, token: '' }));
    expect(loadSession(session, NOW)).toBeNull();
    session.setItem('lumalens.session', JSON.stringify({ ...value, user: undefined }));
    expect(loadSession(session, NOW)).toBeNull();
  });

  it('survives storage that throws (blocked cookies, private mode)', () => {
    const broken: KeyValueStore = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    expect(loadSession(broken)).toBeNull();
    expect(() => saveSession(broken, broken, value)).not.toThrow();
    expect(() => clearSession(broken)).not.toThrow();
    expect(rememberedUrl(broken)).toBe('');
  });

  it('normalises pasted API URLs', () => {
    expect(normalizeApiUrl('  https://abc.lambda-url.us-east-1.on.aws/ ')).toBe('https://abc.lambda-url.us-east-1.on.aws');
    expect(normalizeApiUrl('http://localhost:3000//')).toBe('http://localhost:3000');
    expect(normalizeApiUrl('abc.lambda-url.us-east-1.on.aws')).toBeNull();
    expect(normalizeApiUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeApiUrl('')).toBeNull();
  });
});
