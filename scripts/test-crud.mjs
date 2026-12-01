// Runs the full project + bug cycle against the deployed API and saves the transcript as evidence.
//
// Usage (PowerShell):
//   $env:LUMALENS_API_URL = "https://<url-id>.lambda-url.us-east-1.on.aws"   (or an API Gateway invoke URL)
//   $env:LUMALENS_ADMIN_KEY = "<the admin key set on the Lambda>"
//   npm run test:crud                     # writes docs/evidence/crud-test.txt
//   node scripts/test-crud.mjs --out <path>
//   node scripts/test-crud.mjs --keep     # stop before cleanup so the project and bug stay
//   node scripts/test-crud.mjs --uploads  # also test POST /uploads + presigned S3 PUTs
//                                         # (or set LUMALENS_TEST_UPLOADS=1)
//
// What it checks, in order:
//   - 401 without a key; the admin key creates two projects (A and B) and gets their keys.
//   - A's project key creates a bug (201, projectId = A); the admin reads it, lists A's bugs
//     and sees A's reportCount and lastBuildVersion move.
//   - A's key is write-only: GET /bugs/{id}, GET /projects/{id}/bugs and DELETE are 403.
//   - B's key can't touch A's bug: PUT /bugs/{id} and POST /uploads are 404.
//   - The admin key can't create bugs (403); the admin marks the bug fixed.
//   - DELETE of A while it has a bug is 409; after rotating A's key the old one is 401.
//   - Cleanup: delete the bug (204, then 404), then both projects (204, then 404).
// Exits with code 1 if any step returns a different status.
//
// With --uploads, a second bug is created in A and: POST /uploads 201 (screenshot and log),
// S3 PUT 200 for each, PUT /bugs/{id} 200 with screenshotKey/logKey, GET 200 showing both keys.
// That bug, its two S3 objects and project A are left in place for the evidence screenshots.
//
// Keys never appear in the transcript: headers are shown as ***, and project keys in responses
// are cut to their prefix and keyHint.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
const outFile = outArg > -1 && process.argv[outArg + 1]
  ? resolve(process.argv[outArg + 1])
  : join(root, 'docs', 'evidence', 'crud-test.txt');

const keep = process.argv.includes('--keep');
const uploads = process.argv.includes('--uploads') || process.env.LUMALENS_TEST_UPLOADS === '1';
const baseUrl = (process.env.LUMALENS_API_URL ?? '').trim().replace(/\/+$/, '');
const adminKey = (process.env.LUMALENS_ADMIN_KEY ?? '').trim();
if (!baseUrl || !adminKey) {
  console.error('Set LUMALENS_API_URL and LUMALENS_ADMIN_KEY first (see the comment at the top of this file).');
  process.exit(2);
}

const lines = [];
const log = (line = '') => {
  console.log(line);
  lines.push(line);
};

let failures = 0;
const check = (ok, label) => {
  if (!ok) failures += 1;
  log(`${ok ? 'PASS' : 'FAIL'}: ${label}`);
  log();
};

/** `llk_<projectId>.<secret>` → `llk_<projectId>.…<last 4>`, so a transcript never holds a usable key. */
const maskKey = (k) => (typeof k === 'string' && k.startsWith('llk_') ? `${k.split('.')[0]}.…${k.slice(-4)}` : k);
const maskKeys = (v) => (v?.projectKey ? { ...v, projectKey: maskKey(v.projectKey) } : v);

/**
 * One API call, logged. `as` is 'admin', 'none', or { name, key } for a project key.
 */
async function step(label, method, path, { body, as = 'admin', expect, mask = maskKeys }) {
  const headers = { 'content-type': 'application/json' };
  let who;
  if (as === 'admin') {
    headers['x-lumalens-admin-key'] = adminKey;
    who = '(x-lumalens-admin-key: ***)';
  } else if (as === 'none') {
    who = '(no key header)';
  } else {
    headers['x-lumalens-key'] = as.key;
    who = `(x-lumalens-key: project ${as.name} ***)`;
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const pass = res.status === expect;
  if (!pass) failures += 1;

  log(`### ${label}`);
  log(`> ${method} ${path}  ${who}`);
  if (body !== undefined) log(`> ${JSON.stringify(body)}`);
  log(`< HTTP ${res.status}  [expected ${expect}: ${pass ? 'PASS' : 'FAIL'}]`);
  let parsed;
  if (text) {
    try {
      parsed = JSON.parse(text);
      log(JSON.stringify(mask(parsed), null, 2));
    } catch {
      log(text);
    }
  }
  log();
  return parsed;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * GET /projects/{id}/bugs reads a GSI, which can lag a write by a moment. Retry a few times
 * until the bug shows up before calling it a failure.
 */
async function listUntil(label, projectId, query, bugId) {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const list = await step(`${label}${attempt > 1 ? ` (retry ${attempt})` : ''}`, 'GET', `/projects/${projectId}/bugs${query}`, { expect: 200 });
    if (list?.items?.some((b) => b.id === bugId)) return true;
    await sleep(1000);
  }
  return false;
}

log('LumaLens CRUD test (projects)');
log(`Date (UTC): ${new Date().toISOString()}`);
log(`API: ${baseUrl}`);
log();

const runTag = new Date().toISOString().replace(/\D/g, '').slice(0, 14);

await step('1. Request without a key', 'GET', '/projects', { as: 'none', expect: 401 });

const a = await step('2. Create project A', 'POST', '/projects', {
  expect: 201,
  body: { name: `CRUD test A ${runTag}`, engine: 'unity', description: 'Created by scripts/test-crud.mjs' },
});
const b = await step('3. Create project B (for cross-project checks)', 'POST', '/projects', {
  expect: 201,
  body: { name: `CRUD test B ${runTag}`, engine: 'godot' },
});

const projectA = a?.project?.id;
const projectB = b?.project?.id;
let keyA = { name: 'A', key: a?.projectKey };
const keyB = { name: 'B', key: b?.projectKey };
let bugId;
let uploadsOk = true;
let leftProjectA = false;

if (!projectA || !projectB || !keyA.key || !keyB.key) {
  log('Creating the projects failed; stopping.');
  failures += 1;
} else {
  check(a.project.keyHint === keyA.key.slice(-4) && !('keyHash' in a.project), 'project A has keyHint and no keyHash');

  const created = await step("4. Create bug report with A's project key", 'POST', '/bugs', {
    as: keyA,
    expect: 201,
    body: {
      title: 'Buildings no longer turn see-through in build',
      description: 'Works in Play Mode; in the build the occluding building stays opaque. No console error.',
      severity: 'high',
      engine: 'unity',
      runContext: 'build',
      buildVersion: '0.3.1',
      platform: 'webgl',
      scene: 'Town',
      posX: 12.5,
      posY: 0,
      posZ: -4.25,
      coordSpace: '3d',
    },
  });
  bugId = created?.id;
  check(created?.projectId === projectA, 'the bug got projectId A from the key');
}

if (bugId) {
  await step('5. Admin gets the report', 'GET', `/bugs/${bugId}`, { expect: 200 });
  const listed = await listUntil("6. Admin lists A's open reports for build 0.3.1", projectA, '?status=open&buildVersion=0.3.1', bugId);
  check(listed, "the bug is in A's list");
  const listedB = await step("7. Admin lists B's reports", 'GET', `/projects/${projectB}/bugs`, { expect: 200 });
  check(Array.isArray(listedB?.items) && !listedB.items.some((x) => x.id === bugId), "the bug is not in B's list");

  const stats = await step('8. Admin gets project A', 'GET', `/projects/${projectA}`, { expect: 200 });
  check(stats?.reportCount === 1 && stats?.lastBuildVersion === '0.3.1' && !!stats?.lastReportAt,
    'A shows reportCount 1, lastBuildVersion 0.3.1 and lastReportAt');

  await step("9. A's key can't read the report", 'GET', `/bugs/${bugId}`, { as: keyA, expect: 403 });
  await step("10. A's key can't list A's reports", 'GET', `/projects/${projectA}/bugs`, { as: keyA, expect: 403 });
  await step("11. A's key can't delete the report", 'DELETE', `/bugs/${bugId}`, { as: keyA, expect: 403 });
  await step("12. A's key can't create a project", 'POST', '/projects', { as: keyA, expect: 403, body: { name: 'x', engine: 'unity' } });
  await step("13. B's key can't attach a file to A's report", 'PUT', `/bugs/${bugId}`, {
    as: keyB,
    expect: 404,
    body: { logKey: `logs/${projectB}/${bugId}.txt` },
  });
  await step("14. B's key can't presign uploads for A's report", 'POST', '/uploads', {
    as: keyB,
    expect: 404,
    body: { bugId, kind: 'log' },
  });
  await step('15. The admin key cannot create bugs (no project)', 'POST', '/bugs', {
    expect: 403,
    body: { title: 'x', severity: 'low', engine: 'unity', runContext: 'build', buildVersion: '0.3.1', platform: 'windows' },
  });
  await step('16. Admin marks it fixed', 'PUT', `/bugs/${bugId}`, { expect: 200, body: { status: 'fixed' } });
  await step('17. Delete project A while it has a bug', 'DELETE', `/projects/${projectA}`, { expect: 409 });

  const oldKeyA = keyA;
  const rotated = await step("18. Rotate A's key", 'POST', `/projects/${projectA}/key`, { expect: 201 });
  if (rotated?.projectKey) keyA = { name: 'A (rotated)', key: rotated.projectKey };
  await step("19. A's old key after rotation", 'POST', '/uploads', { as: oldKeyA, expect: 401, body: { bugId, kind: 'log' } });
}

// 1x1 transparent PNG.
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** PUT a file to a presigned S3 URL. The query string (signature, session token) is never logged. */
async function s3Put(label, uploadUrl, contentType, data) {
  const res = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': contentType }, body: data });
  const text = await res.text();
  const pass = res.status === 200;
  if (!pass) failures += 1;
  const u = new URL(uploadUrl);
  log(`### ${label}`);
  log(`> PUT ${u.origin}${u.pathname}?<presigned query: ***>`);
  log(`> Content-Type: ${contentType}, ${data.length} bytes`);
  log(`< HTTP ${res.status}  [expected 200: ${pass ? 'PASS' : 'FAIL'}]`);
  if (!pass && text) log(text);
  log();
}

/** The API response minus the presigned URL, which carries a temporary credential. */
const maskTicket = (t) => (t?.uploadUrl ? { ...t, uploadUrl: '<presigned, masked>' } : t);

async function uploadSteps() {
  log('## Uploads (--uploads)');
  log();
  const bug = await step("U1. Create bug report for uploads with A's key", 'POST', '/bugs', {
    as: keyA,
    expect: 201,
    body: {
      title: 'Upload test: screenshot and log attached',
      severity: 'low',
      engine: 'unity',
      runContext: 'build',
      buildVersion: '0.3.1',
      platform: 'windows',
    },
  });
  const upBugId = bug?.id;
  if (!upBugId) {
    log('Create did not return an id; skipping upload steps.');
    return false;
  }

  const shot = await step('U2. Presign screenshot upload', 'POST', '/uploads', {
    as: keyA,
    expect: 201,
    body: { bugId: upBugId, kind: 'screenshot' },
    mask: maskTicket,
  });
  const logT = await step('U3. Presign log upload', 'POST', '/uploads', {
    as: keyA,
    expect: 201,
    body: { bugId: upBugId, kind: 'log' },
    mask: maskTicket,
  });
  if (!shot?.uploadUrl || !logT?.uploadUrl) {
    log('Presign failed; skipping S3 PUTs.');
    return false;
  }
  check(shot.key === `screenshots/${projectA}/${upBugId}.png` && logT.key === `logs/${projectA}/${upBugId}.txt`,
    "S3 keys are under project A's prefix");

  await s3Put('U4. PUT screenshot to S3', shot.uploadUrl, shot.contentType, PNG_1PX);
  await s3Put(
    'U5. PUT log to S3',
    logT.uploadUrl,
    logT.contentType,
    Buffer.from(`LumaLens upload test ${new Date().toISOString()}\n`, 'utf8'),
  );

  await step('U6. Attach the keys to the report', 'PUT', `/bugs/${upBugId}`, {
    as: keyA,
    expect: 200,
    body: { screenshotKey: shot.key, logKey: logT.key },
  });
  const after = await step('U7. Admin gets the report with its keys', 'GET', `/bugs/${upBugId}`, { expect: 200 });
  check(after?.screenshotKey === shot.key && after?.logKey === logT.key, `keys stored on the report (${shot.key}, ${logT.key})`);
  log(`Bug ${upBugId}, both S3 objects and project A were left in place for the evidence screenshots.`);
  log();
  return true;
}

if (bugId && uploads) uploadsOk = await uploadSteps();

if (bugId && !keep) {
  log('## Cleanup');
  log();
  await step('20. Delete the report', 'DELETE', `/bugs/${bugId}`, { expect: 204 });
  await step('21. Get after delete', 'GET', `/bugs/${bugId}`, { expect: 404 });
  if (uploads) {
    leftProjectA = true;
  } else {
    // The GSI can still list the deleted bug for a moment; retry the 409 away.
    let res;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      res = await fetch(`${baseUrl}/projects/${projectA}`, { method: 'DELETE', headers: { 'x-lumalens-admin-key': adminKey } });
      if (res.status !== 409) break;
      await sleep(1000);
    }
    log('### 22. Delete project A');
    log(`> DELETE /projects/${projectA}  (x-lumalens-admin-key: ***)`);
    log(`< HTTP ${res.status}  [expected 204: ${res.status === 204 ? 'PASS' : 'FAIL'}]`);
    log();
    if (res.status !== 204) failures += 1;
    await step('23. Get project A after delete', 'GET', `/projects/${projectA}`, { expect: 404 });
  }
}
if (projectB && !keep) {
  await step('24. Delete project B', 'DELETE', `/projects/${projectB}`, { expect: 204 });
}
if (keep && projectA) {
  log(`--keep: project A ${projectA} (with bug ${bugId}) and project B ${projectB} were left in place.`);
  log();
} else if (leftProjectA) {
  log(`Project A ${projectA} was left in place because it holds the upload test bug.`);
  log();
}

const allOk = failures === 0 && bugId && uploadsOk;
log(allOk ? 'RESULT: all steps passed' : `RESULT: ${failures} step(s) failed`);

await mkdir(dirname(outFile), { recursive: true });
await writeFile(outFile, `${lines.join('\n')}\n`, 'utf8');
console.log(`\nSaved transcript to ${outFile}`);
process.exit(allOk ? 0 : 1);
