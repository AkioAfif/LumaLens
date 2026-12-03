// Checks CORS on the deployed API the way a browser (WebGL build, loader snippet, future dashboard)
// sees it, and saves the transcript as evidence.
//
// Usage (PowerShell), with the lab session's Function URL and admin key:
//   $env:LUMALENS_API_URL = "https://<url-id>.lambda-url.us-east-1.on.aws"
//   $env:LUMALENS_ADMIN_KEY = "<the admin key set on the Lambda>"
//   npm run test:cors                               # writes docs/evidence/cors-test.txt
//   node scripts/test-cors.mjs --origin https://html-classic.itch.zone
//   node scripts/test-cors.mjs --blocked-origin https://evil.example   # once AllowOrigins is narrowed
//   node scripts/test-cors.mjs --out <path>
//
// What it checks:
//   1. Preflight (OPTIONS) for every route a browser calls: POST /bugs, POST /uploads and
//      PUT /bugs/{id} with x-lumalens-key (game and loader snippet), GET /projects with
//      x-lumalens-admin-key (scripts), Authorization (dashboard session) and the sign-in route. Each must allow the origin, the method and the headers.
//   2. Real responses carry access-control-allow-origin too, including a 401, so the page can
//      read the error instead of seeing an opaque CORS failure.
//   3. The S3 bucket's preflight for the presigned screenshot PUT (Content-Type: image/png).
//      This needs a real presigned URL, so the script creates a throwaway project and bug, and
//      deletes both at the end (no S3 object is written).
//   4. With --blocked-origin: that origin gets no access-control-allow-origin (only meaningful
//      after AllowOrigins is narrowed from "*").
// Exits with code 1 if any check fails. Keys never appear in the transcript.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};

const baseUrl = (process.env.LUMALENS_API_URL ?? '').trim().replace(/\/+$/, '');
const adminKey = (process.env.LUMALENS_ADMIN_KEY ?? '').trim();
if (!baseUrl || !adminKey) {
  console.error('Set LUMALENS_API_URL and LUMALENS_ADMIN_KEY first (see the comment at the top of this file).');
  process.exit(2);
}
const origin = arg('--origin') ?? 'https://lumalens-cors-test.example';
const blockedOrigin = arg('--blocked-origin');
const outFile = resolve(arg('--out') ?? join(root, 'docs', 'evidence', 'cors-test.txt'));

const lines = [];
const log = (line = '') => {
  console.log(line);
  lines.push(line);
};
let projectKey = '';
const mask = (s) => [adminKey, projectKey].filter(Boolean).reduce((t, k) => t.split(k).join('***'), String(s));

let failures = 0;
const check = (ok, label) => {
  if (!ok) failures += 1;
  log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`);
};

const listHas = (header, wanted) => {
  if (!header) return false;
  const items = header.split(',').map((s) => s.trim().toLowerCase());
  return items.includes('*') || items.includes(wanted.toLowerCase());
};
const allowsOrigin = (res, o) => {
  const v = res.headers.get('access-control-allow-origin');
  return v === '*' || v === o;
};

async function preflight(url, method, headers, label, o = origin) {
  log(`> OPTIONS ${label}  (Origin: ${o}, method ${method}, headers ${headers.join(', ')})`);
  const res = await fetch(url, {
    method: 'OPTIONS',
    headers: {
      origin: o,
      'access-control-request-method': method,
      'access-control-request-headers': headers.join(','),
    },
  });
  const allow = {
    origin: res.headers.get('access-control-allow-origin'),
    methods: res.headers.get('access-control-allow-methods'),
    headers: res.headers.get('access-control-allow-headers'),
    maxAge: res.headers.get('access-control-max-age'),
  };
  log(`< HTTP ${res.status}  allow-origin=${allow.origin ?? '(none)'}  allow-methods=${allow.methods ?? '(none)'}  allow-headers=${allow.headers ?? '(none)'}${allow.maxAge ? `  max-age=${allow.maxAge}` : ''}`);
  return { res, allow };
}

async function checkPreflight(path, method, headers) {
  const { res, allow } = await preflight(`${baseUrl}${path}`, method, headers, `${path}`);
  check(res.status >= 200 && res.status < 300, `${method} ${path}: preflight answered with 2xx (not 401/404 from the handler)`);
  check(allowsOrigin(res, origin), `${method} ${path}: origin allowed`);
  check(listHas(allow.methods, method), `${method} ${path}: method ${method} allowed`);
  for (const h of headers) check(listHas(allow.headers, h), `${method} ${path}: header ${h} allowed`);
}

async function api(method, path, { key, admin, body, withOrigin = true } = {}) {
  const headers = {};
  if (withOrigin) headers.origin = origin;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['x-lumalens-key'] = key;
  if (admin) headers['x-lumalens-admin-key'] = adminKey;
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { res, json, text };
}

async function main() {
  log('# LumaLens CORS test');
  log(`API: ${baseUrl}`);
  log(`Origin: ${origin}`);
  log(`Started: ${new Date().toISOString()}`);

  log('');
  log('## 1. Preflight on the Function URL');
  await checkPreflight('/bugs', 'POST', ['content-type', 'x-lumalens-key']);
  await checkPreflight('/uploads', 'POST', ['content-type', 'x-lumalens-key']);
  await checkPreflight('/bugs/00000000-0000-4000-8000-000000000000', 'PUT', ['content-type', 'x-lumalens-key']);
  await checkPreflight('/projects', 'GET', ['x-lumalens-admin-key']);
  await checkPreflight('/projects', 'GET', ['authorization']);
  await checkPreflight('/auth/login', 'POST', ['content-type']);

  log('');
  log('## 2. Real responses carry the CORS header');
  {
    log('> POST /bugs without a key  (Origin set)');
    const { res, text } = await api('POST', '/bugs', { body: {} });
    log(`< HTTP ${res.status} ${mask(text)}  allow-origin=${res.headers.get('access-control-allow-origin') ?? '(none)'}`);
    check(res.status === 401, '401 without a key (the handler still checks the key)');
    check(allowsOrigin(res, origin), '401 response is readable by the page (allow-origin present)');
  }
  {
    log('> GET /projects  (x-lumalens-admin-key: ***, Origin set)');
    const { res } = await api('GET', '/projects', { admin: true });
    log(`< HTTP ${res.status}  allow-origin=${res.headers.get('access-control-allow-origin') ?? '(none)'}`);
    check(res.status === 200, 'admin list returns 200');
    check(allowsOrigin(res, origin), '200 response is readable by the page');
    const dupes = (res.headers.get('access-control-allow-origin') ?? '').split(',').length;
    check(dupes <= 1, 'allow-origin appears once (handler and Function URL must not both add it)');
  }

  log('');
  log('## 3. S3 preflight for the presigned screenshot upload');
  let projectId, bugId;
  try {
    log('> POST /projects  (x-lumalens-admin-key: ***)');
    const p = await api('POST', '/projects', {
      admin: true,
      withOrigin: false,
      body: { name: `CORS test ${new Date().toISOString().slice(0, 19)}`, engine: 'unity', description: 'Created and deleted by scripts/test-cors.mjs' },
    });
    log(`< HTTP ${p.res.status}`);
    if (p.res.status !== 201) throw new Error(`creating the project failed: ${p.res.status} ${mask(p.text)}`);
    projectId = p.json.project.id;
    projectKey = p.json.projectKey;
    log(`  project ${projectId} (key llk_…${p.json.project.keyHint})`);

    log('> POST /bugs  (x-lumalens-key: ***, Origin set)');
    const b = await api('POST', '/bugs', {
      key: projectKey,
      body: { title: 'CORS test', severity: 'low', source: 'manual', engine: 'unity', runContext: 'build', buildVersion: 'cors-test', platform: 'webgl' },
    });
    log(`< HTTP ${b.res.status}  allow-origin=${b.res.headers.get('access-control-allow-origin') ?? '(none)'}`);
    check(b.res.status === 201 && allowsOrigin(b.res, origin), 'POST /bugs with the project key: 201, readable by the page');
    if (b.res.status !== 201) throw new Error(`creating the bug failed: ${b.res.status} ${mask(b.text)}`);
    bugId = b.json.id;

    log('> POST /uploads {kind: screenshot}  (x-lumalens-key: ***, Origin set)');
    const u = await api('POST', '/uploads', { key: projectKey, body: { bugId, kind: 'screenshot' } });
    log(`< HTTP ${u.res.status}  allow-origin=${u.res.headers.get('access-control-allow-origin') ?? '(none)'}`);
    check(u.res.status === 201 && allowsOrigin(u.res, origin), 'POST /uploads: 201, readable by the page');
    if (u.res.status === 201) {
      const s3 = new URL(u.json.uploadUrl);
      const { res, allow } = await preflight(u.json.uploadUrl, 'PUT', ['content-type'], `S3 ${s3.host}/${u.json.key} (presigned)`);
      check(res.status === 200, 'S3 preflight returns 200');
      check(allowsOrigin(res, origin), 'S3 allows the origin');
      check(listHas(allow.methods, 'PUT'), 'S3 allows PUT');
      check(listHas(allow.headers, 'content-type'), 'S3 allows the Content-Type header');
    }
  } finally {
    if (bugId) {
      const d = await api('DELETE', `/bugs/${bugId}`, { admin: true, withOrigin: false });
      log(`> DELETE /bugs/${bugId}  < HTTP ${d.res.status}`);
      check(d.res.status === 204, 'cleanup: test bug deleted');
    }
    if (projectId) {
      const d = await api('DELETE', `/projects/${projectId}`, { admin: true, withOrigin: false });
      log(`> DELETE /projects/${projectId}  < HTTP ${d.res.status}`);
      check(d.res.status === 204, 'cleanup: test project deleted');
    }
  }

  if (blockedOrigin) {
    log('');
    log('## 4. A disallowed origin is refused');
    const { res } = await preflight(`${baseUrl}/bugs`, 'POST', ['content-type', 'x-lumalens-key'], '/bugs', blockedOrigin);
    const v = res.headers.get('access-control-allow-origin');
    check(v !== '*' && v !== blockedOrigin, `${blockedOrigin} gets no access-control-allow-origin`);
  }
}

try {
  await main();
} catch (err) {
  failures += 1;
  log(`ERROR: ${mask(err?.message ?? err)}`);
}
log('');
log(failures === 0 ? 'RESULT: all checks passed' : `RESULT: ${failures} check(s) failed`);
await mkdir(dirname(outFile), { recursive: true });
await writeFile(outFile, lines.join('\n') + '\n');
console.log(`\nSaved to ${outFile}`);
process.exit(failures === 0 ? 0 : 1);
