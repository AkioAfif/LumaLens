// Verification for the final submission: data persists across a Lambda restart, and one
// failure/recovery scenario (S3 configuration lost → 500 + CloudWatch error → restored → works).
// Saves the transcript as evidence.
//
// Needs, besides the two env vars of test-crud.mjs, the AWS CLI with the sandbox's credentials:
// easiest from CloudShell (Node.js 20 and the CLI are preinstalled), in the cloned repo:
//   read -rs LUMALENS_ADMIN_KEY && export LUMALENS_ADMIN_KEY   # typed, so it stays out of the history
//   export LUMALENS_API_URL=https://<url-id>.lambda-url.us-east-1.on.aws
//   node scripts/test-recovery.mjs              # writes docs/evidence/recovery-test.txt
//   node scripts/test-recovery.mjs --keep       # leave the test project and bug in place
//   node scripts/test-recovery.mjs --out <path>
// From a PC it works the same way once the session's credentials are in ~/.aws/credentials
// (PowerShell: $env:LUMALENS_API_URL = ...; $env:LUMALENS_ADMIN_KEY = ...; npm run test:recovery).
//
// Part 1, persistence after restart:
//   P1–P3  create a project and a bug with its key, change the bug (status, description), read it back.
//   P4     restart the Lambda: update its Description, which makes Lambda retire every running
//          execution environment, so the next request starts a new one (a cold start).
//   P5–P6  read the bug and the project again. They must be unchanged, and the response must come
//          from a new environment: its x-lumalens-instance header was never seen before the restart.
// Part 2, failure and recovery:
//   F1     POST /uploads works (201).
//   F2     failure: BUCKET_NAME is removed from the Lambda's environment (a bad config change).
//   F3–F4  POST /uploads is 500 internal_error, while reading the bug still works (200): the failure
//          stays in the one feature that needs S3, and no data is lost.
//   F5     CloudWatch Logs has the error "BUCKET_NAME env var is not set" (how it's diagnosed).
//   F6     recovery: the original environment is put back.
//   F7–F8  POST /uploads is 201 again, and the bug is still intact.
// The original environment and description are always restored, also when a step fails or the
// script is interrupted (Ctrl+C). Exits with code 1 if any check fails.
//
// Keys never appear in the transcript: headers are shown as ***, project keys are cut to their
// prefix and hint, presigned URLs are masked, and environment variables are listed by name only.
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FUNCTION_NAME = 'lumalens-api';
const REGION = 'us-east-1';
const LOG_GROUP = `/aws/lambda/${FUNCTION_NAME}`;
const UPLOAD_ERROR = 'BUCKET_NAME env var is not set';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.indexOf('--out');
const outFile = outArg > -1 && process.argv[outArg + 1]
  ? resolve(process.argv[outArg + 1])
  : join(root, 'docs', 'evidence', 'recovery-test.txt');
const keep = process.argv.includes('--keep');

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- AWS CLI ---------------------------------------------------------------

/** Runs the AWS CLI without a shell, so nothing (the admin key in the environment) lands in a history. */
const aws = (...args) =>
  execFileSync('aws', [...args, '--region', REGION], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
const awsJson = (...args) => JSON.parse(aws(...args, '--output', 'json'));

const getConfig = () => awsJson('lambda', 'get-function-configuration', '--function-name', FUNCTION_NAME);
const waitUpdated = () => aws('lambda', 'wait', 'function-updated', '--function-name', FUNCTION_NAME);

/** Variable names only: the values include the admin key. */
const names = (vars) => Object.keys(vars ?? {}).sort().join(', ') || '(none)';

function setEnvironment(vars) {
  aws('lambda', 'update-function-configuration', '--function-name', FUNCTION_NAME,
    '--environment', JSON.stringify({ Variables: vars }), '--output', 'json');
  waitUpdated();
}

function setDescription(text) {
  aws('lambda', 'update-function-configuration', '--function-name', FUNCTION_NAME,
    '--description', text, '--output', 'json');
  waitUpdated();
}

// ---- API calls -------------------------------------------------------------

const maskKey = (k) => (typeof k === 'string' && k.startsWith('llk_') ? `${k.split('.')[0]}.…${k.slice(-4)}` : k);
const maskResponse = (v) => {
  if (!v || typeof v !== 'object') return v;
  const out = { ...v };
  if (out.projectKey) out.projectKey = maskKey(out.projectKey);
  if (out.uploadUrl) out.uploadUrl = '<presigned, masked>';
  return out;
};

/** Every x-lumalens-instance seen so far, to tell a fresh execution environment from a warm one. */
const instancesSeen = new Set();

/** One API call, logged. `as` is 'admin' or { name, key } for a project key. */
async function step(label, method, path, { body, as = 'admin', expect }) {
  const headers = { 'content-type': 'application/json' };
  let who;
  if (as === 'admin') {
    headers['x-lumalens-admin-key'] = adminKey;
    who = '(x-lumalens-admin-key: ***)';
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
  const instance = res.headers.get('x-lumalens-instance');
  const pass = res.status === expect;
  if (!pass) failures += 1;

  log(`### ${label}`);
  log(`> ${method} ${path}  ${who}`);
  if (body !== undefined) log(`> ${JSON.stringify(body)}`);
  log(`< HTTP ${res.status}  [expected ${expect}: ${pass ? 'PASS' : 'FAIL'}]  x-lumalens-instance: ${instance ?? '(none)'}`);
  let parsed;
  if (text) {
    try {
      parsed = JSON.parse(text);
      log(JSON.stringify(maskResponse(parsed), null, 2));
    } catch {
      log(text);
    }
  }
  log();
  return { status: res.status, body: parsed, instance };
}

/** The fields of a bug that must survive a restart unchanged. */
const bugState = (b) => JSON.stringify(
  ['id', 'projectId', 'title', 'description', 'severity', 'status', 'buildVersion', 'platform', 'createdAt', 'updatedAt']
    .map((k) => [k, b?.[k]]),
);
const projectState = (p) => JSON.stringify(['id', 'name', 'reportCount', 'lastBuildVersion', 'keyHint'].map((k) => [k, p?.[k]]));

// ---- Run -------------------------------------------------------------------

log('LumaLens verification: persistence after restart, and failure/recovery');
log(`Date (UTC): ${new Date().toISOString()}`);
log(`API: ${baseUrl}`);
log(`Function: ${FUNCTION_NAME} (${REGION})`);
log();

let original;
try {
  original = getConfig();
} catch (err) {
  console.error(`Could not read the Lambda configuration with the AWS CLI: ${err.stderr || err.message}`);
  console.error('Run this from CloudShell, or put the sandbox session credentials in ~/.aws/credentials.');
  process.exit(2);
}
const originalVars = original.Environment?.Variables ?? {};
const originalDescription = original.Description ?? '';
log(`Lambda environment variables (names only): ${names(originalVars)}`);
log();
if (!originalVars.BUCKET_NAME) {
  console.error('BUCKET_NAME is not set on the Lambda; set it first (README, Deploy step 5).');
  process.exit(2);
}

let envChanged = false;
let descriptionChanged = false;
let restored = false;

/** Puts the original environment and description back. Safe to call more than once. */
function restore() {
  if (restored) return;
  restored = true;
  try {
    if (envChanged) setEnvironment(originalVars);
    if (descriptionChanged) setDescription(originalDescription);
  } catch (err) {
    console.error(`\n!!! Could not restore the Lambda configuration: ${err.stderr || err.message}`);
    console.error(`!!! Put these environment variables back in the console: ${names(originalVars)}`);
  }
}
process.on('SIGINT', () => {
  console.error('\nInterrupted: restoring the Lambda configuration...');
  restore();
  process.exit(130);
});

const runTag = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
let projectId;
let bugId;

try {
  log('## Part 1: data persists after a Lambda restart');
  log();

  const p = await step('P1. Create a project', 'POST', '/projects', {
    expect: 201,
    body: { name: `Recovery test ${runTag}`, engine: 'unity', description: 'Created by scripts/test-recovery.mjs' },
  });
  projectId = p.body?.project?.id;
  const projectKey = { name: 'R', key: p.body?.projectKey };
  if (!projectId || !projectKey.key) throw new Error('creating the project failed');

  const b = await step("P2. Create a bug with the project's key", 'POST', '/bugs', {
    as: projectKey,
    expect: 201,
    body: {
      title: 'Persistence check: falls through the floor after loading a save',
      severity: 'high',
      engine: 'unity',
      runContext: 'build',
      buildVersion: '1.0.0',
      platform: 'windows',
    },
  });
  bugId = b.body?.id;
  if (!bugId) throw new Error('creating the bug failed');

  await step('P3. Admin changes the bug (UPDATE)', 'PUT', `/bugs/${bugId}`, {
    expect: 200,
    body: { status: 'in_progress', description: `Written before the restart (${runTag})` },
  });
  const before = await step('P3b. Admin reads the bug before the restart', 'GET', `/bugs/${bugId}`, { expect: 200 });
  const projectBefore = await step('P3c. Admin reads the project before the restart', 'GET', `/projects/${projectId}`, { expect: 200 });
  for (const r of [p, b, before, projectBefore]) if (r.instance) instancesSeen.add(r.instance);
  log(`Execution environments seen before the restart: ${[...instancesSeen].join(', ') || '(none)'}`);
  log();

  log('### P4. Restart the Lambda');
  log(`$ aws lambda update-function-configuration --function-name ${FUNCTION_NAME} --description "LumaLens restart test ${runTag}"`);
  log(`$ aws lambda wait function-updated --function-name ${FUNCTION_NAME}`);
  descriptionChanged = true;
  setDescription(`LumaLens restart test ${runTag}`);
  log('Updated. Lambda retires every running execution environment after a configuration change.');
  log();

  const after = await step('P5. Admin reads the bug after the restart', 'GET', `/bugs/${bugId}`, { expect: 200 });
  const projectAfter = await step('P6. Admin reads the project after the restart', 'GET', `/projects/${projectId}`, { expect: 200 });
  check(!!after.instance && !instancesSeen.has(after.instance),
    `the response came from a new execution environment (${after.instance ?? 'no header'}; before: ${[...instancesSeen].join(', ')})`);
  check(bugState(after.body) === bugState(before.body),
    'the bug is unchanged after the restart (title, status in_progress, description, createdAt, updatedAt, ...)');
  check(projectState(projectAfter.body) === projectState(projectBefore.body) && projectAfter.body?.reportCount === 1,
    'the project is unchanged after the restart (reportCount 1, lastBuildVersion 1.0.0)');
  if (after.instance) instancesSeen.add(after.instance);

  log('## Part 2: failure and recovery (S3 configuration lost)');
  log();

  await step('F1. Presign a screenshot upload (works)', 'POST', '/uploads', {
    as: projectKey,
    expect: 201,
    body: { bugId, kind: 'screenshot' },
  });

  const { BUCKET_NAME: _removed, ...withoutBucket } = originalVars;
  log('### F2. Failure: BUCKET_NAME is removed from the Lambda environment');
  log(`Environment before: ${names(originalVars)}`);
  log(`Environment now:    ${names(withoutBucket)}`);
  const failedAt = Date.now();
  envChanged = true;
  setEnvironment(withoutBucket);
  log('Updated.');
  log();

  const broken = await step('F3. Presign a screenshot upload (fails)', 'POST', '/uploads', {
    as: projectKey,
    expect: 500,
    body: { bugId, kind: 'screenshot' },
  });
  check(broken.body?.error === 'internal_error', 'the client gets only {"error":"internal_error"}, no details');
  const stillReadable = await step('F4. Admin reads the bug during the failure', 'GET', `/bugs/${bugId}`, { expect: 200 });
  check(bugState(stillReadable.body) === bugState(before.body), 'the rest of the API still works and the data is intact');

  log(`### F5. CloudWatch Logs: ${LOG_GROUP}`);
  log(`$ aws logs filter-log-events --log-group-name ${LOG_GROUP} --filter-pattern '"${UPLOAD_ERROR}"'`);
  let events = [];
  for (let attempt = 1; attempt <= 12 && events.length === 0; attempt += 1) {
    if (attempt > 1) await sleep(5000);
    try {
      events = awsJson('logs', 'filter-log-events', '--log-group-name', LOG_GROUP,
        '--start-time', String(failedAt), '--filter-pattern', `"${UPLOAD_ERROR}"`).events ?? [];
    } catch (err) {
      log(`(filter-log-events failed: ${String(err.stderr || err.message).trim()})`);
      break;
    }
  }
  for (const e of events.slice(0, 3)) log(`${new Date(e.timestamp).toISOString()}  ${e.message.trim()}`);
  log();
  check(events.length > 0, `CloudWatch has the error "${UPLOAD_ERROR}" (found ${events.length})`);

  log('### F6. Recovery: the original environment is put back');
  restore();
  envChanged = false;
  descriptionChanged = false;
  const now = getConfig();
  log(`Environment now: ${names(now.Environment?.Variables)}`);
  log();
  check(names(now.Environment?.Variables) === names(originalVars), 'the environment is back to the original variables');

  await step('F7. Presign a screenshot upload (works again)', 'POST', '/uploads', {
    as: projectKey,
    expect: 201,
    body: { bugId, kind: 'screenshot' },
  });
  const recovered = await step('F8. Admin reads the bug after recovery', 'GET', `/bugs/${bugId}`, { expect: 200 });
  check(bugState(recovered.body) === bugState(before.body), 'the bug is still intact after the failure and recovery');
} catch (err) {
  failures += 1;
  log(`Stopped: ${err.stderr ? String(err.stderr).trim() : err.message}`);
  log();
} finally {
  if (!restored) {
    restore();
    log('The original Lambda environment and description were restored.');
    log();
  }
}

if (!keep && projectId) {
  log('## Cleanup');
  log();
  if (bugId) await step('C1. Delete the bug', 'DELETE', `/bugs/${bugId}`, { expect: 204 });
  // The byProject index can still list the deleted bug for a moment; retry the 409 away.
  let status;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const res = await fetch(`${baseUrl}/projects/${projectId}`, { method: 'DELETE', headers: { 'x-lumalens-admin-key': adminKey } });
    status = res.status;
    if (status !== 409) break;
    await sleep(1000);
  }
  log('### C2. Delete the project');
  log(`> DELETE /projects/${projectId}  (x-lumalens-admin-key: ***)`);
  log(`< HTTP ${status}  [expected 204: ${status === 204 ? 'PASS' : 'FAIL'}]`);
  log();
  if (status !== 204) failures += 1;
} else if (projectId) {
  log(`--keep: project ${projectId} and bug ${bugId} were left in place.`);
  log();
}

log(failures === 0 ? 'RESULT: all checks passed' : `RESULT: ${failures} check(s) failed`);

await mkdir(dirname(outFile), { recursive: true });
await writeFile(outFile, `${lines.join('\n')}\n`, 'utf8');
console.log(`\nSaved transcript to ${outFile}`);
process.exit(failures === 0 ? 0 : 1);
