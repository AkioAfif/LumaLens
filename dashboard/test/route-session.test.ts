import { describe, expect, it } from 'vitest';
import { href, parseRoute, type Route } from '../src/lib/route';
import {
  clearConnection, loadConnection, normalizeApiUrl, rememberedUrl, saveConnection, type KeyValueStore,
} from '../src/lib/session';

describe('routes', () => {
  const routes: Route[] = [
    { name: 'projects' },
    { name: 'project', projectId: '99999999-8888-4777-8666-555555555555' },
    { name: 'bug', bugId: '11111111-2222-4333-8444-555555555555' },
    { name: 'compare', leftId: 'a1', rightId: 'b2' },
  ];

  it.each(routes)('round-trips %o through href and parseRoute', (route) => {
    expect(parseRoute(href(route))).toEqual(route);
  });

  it('falls back to the project list for empty, unknown or unsafe hashes', () => {
    for (const hash of ['', '#', '#/', '#/nope', '#/bugs/', '#/bugs/a/b', '#/bugs/<script>']) {
      expect(parseRoute(hash)).toEqual({ name: 'projects' });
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
  it('keeps the key in session storage and only the URL in local storage', () => {
    const session = memoryStore();
    const local = memoryStore();
    saveConnection(session, local, { apiUrl: 'https://api.test', adminKey: 'secret' });
    expect(loadConnection(session)).toEqual({ apiUrl: 'https://api.test', adminKey: 'secret' });
    expect(rememberedUrl(local)).toBe('https://api.test');
    expect([...local.data.values()].join()).not.toContain('secret');
    clearConnection(session);
    expect(loadConnection(session)).toBeNull();
    expect(rememberedUrl(local)).toBe('https://api.test');
  });

  it('treats corrupt or incomplete data as not connected', () => {
    const session = memoryStore();
    session.setItem('lumalens.connection', '{not json');
    expect(loadConnection(session)).toBeNull();
    session.setItem('lumalens.connection', JSON.stringify({ apiUrl: 'https://x', adminKey: '' }));
    expect(loadConnection(session)).toBeNull();
  });

  it('survives storage that throws (blocked cookies, private mode)', () => {
    const broken: KeyValueStore = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    expect(loadConnection(broken)).toBeNull();
    expect(() => saveConnection(broken, broken, { apiUrl: 'https://x', adminKey: 'k' })).not.toThrow();
    expect(() => clearConnection(broken)).not.toThrow();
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
