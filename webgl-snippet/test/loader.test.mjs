// Unit tests for the WebGL loader snippet. Run: npm run test:webgl (node --test, no dependencies).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const LumaLensLoader = require('../WebGLTemplates/LumaLens/TemplateData/lumalens-loader.js');
const {
  buildPayload, classify, clip, createReporter, dedupeKey, findBuildUrl, install, isBuildFile, isUsable, mostSpecific, plainText,
  MAX_REPORTS_PER_PAGE,
} = LumaLensLoader._internal;

const config = { apiUrl: 'https://api.example.test/', projectKey: ' llk_test.secret ', buildVersion: '0.4.2' };

// Real message Unity 6 shows when a Brotli build is served without Content-Encoding.
const BROTLI_MESSAGE = 'Unable to parse Build/Game.framework.js.br! This can happen if build compression was enabled but web server hosting the content was misconfigured to not serve the file with HTTP Response Header "Content-Encoding: br" present. Check browser Console and Devtools Network tab to debug.';

function stubSend() {
  const calls = [];
  const send = (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return Promise.resolve({ status: 201 });
  };
  return { calls, send };
}

/** Reporter deps with a manual schedule: queued failures are sent only when the test calls flush(). */
function manual(deps) {
  return { schedule: () => {}, ...deps };
}

test('payload matches the POST /bugs schema for a WebGL build', () => {
  const p = buildPayload({ message: 'boom', phase: 'loading', progress: 0.456 }, config, {
    navigator: { userAgent: 'UA/1.0', language: 'id-ID', hardwareConcurrency: 8 },
    screen: { width: 1920, height: 1080 },
    devicePixelRatio: 1.25,
    webgl: 'webgl2',
    location: { origin: 'https://game.example', pathname: '/play/index.html', search: '?token=secret' },
  });
  assert.equal(p.severity, 'crash');
  assert.equal(p.source, 'auto');
  assert.equal(p.engine, 'unity');
  assert.equal(p.runContext, 'build');
  assert.equal(p.platform, 'webgl');
  assert.equal(p.buildVersion, '0.4.2');
  assert.equal(p.title, 'WebGL load failed: boom');
  assert.deepEqual(p.envSnapshot, {
    userAgent: 'UA/1.0',
    language: 'id-ID',
    hardwareConcurrency: 8,
    screen: '1920x1080',
    devicePixelRatio: 1.25,
    webgl: 'webgl2',
    pageUrl: 'https://game.example/play/index.html',
    failure: 'error',
    phase: 'loading',
    progress: 0.46,
  });
  // Only the keys BugReportCreate allows (it is strict).
  const allowed = new Set(['title', 'description', 'severity', 'source', 'engine', 'runContext', 'buildVersion', 'platform', 'envSnapshot']);
  for (const k of Object.keys(p)) assert.ok(allowed.has(k), `unexpected key ${k}`);
});

test('page URL in the snapshot drops the query string', () => {
  const p = buildPayload({ message: 'x' }, config, { location: { origin: 'https://a.test', pathname: '/g/', search: '?k=1' } });
  assert.equal(p.envSnapshot.pageUrl, 'https://a.test/g/');
});

test('values are cut to the API limits', () => {
  const p = buildPayload({ message: 'x'.repeat(5000), stack: 'y'.repeat(5000) }, { ...config, buildVersion: 'v'.repeat(50) }, {});
  assert.equal(p.title.length, 120);
  assert.equal(p.description.length, 2000);
  assert.equal(p.buildVersion.length, 32);
  assert.ok(p.title.endsWith('…'));
});

test('missing build version becomes "unknown"', () => {
  assert.equal(buildPayload({ message: 'x' }, { ...config, buildVersion: '  ' }, {}).buildVersion, 'unknown');
});

test('classifies the Content-Encoding failure', () => {
  assert.equal(classify(BROTLI_MESSAGE).kind, 'compression');
  assert.equal(classify('Unable to parse Build/x.data.gz! ...').kind, 'compression');
});

test('classifies loader, missing file, WebGL support, memory and stall failures', () => {
  assert.equal(classify('ReferenceError: createUnityInstance is not defined').kind, 'loader-missing');
  assert.equal(classify('Failed to load', 'https://g.test/Build/Game.wasm').kind, 'missing-file');
  assert.equal(classify('Failed to load', 'https://g.test/Build/Game.wasm').title, 'WebGL build file failed to load: Game.wasm');
  assert.equal(classify('Your browser does not support WebGL').kind, 'webgl-unsupported');
  assert.equal(classify('RangeError: Out of memory').kind, 'out-of-memory');
  assert.equal(classify('WebGL load stalled: Unity did not start within 120 s').kind, 'stalled');
});

test('finds the build file a download error is about', () => {
  assert.equal(findBuildUrl('Failed to download file Build/Game.data. Loading web pages via a file:// URL'), 'Build/Game.data');
  assert.equal(findBuildUrl('HTTP 404 for https://g.test/x/Build/Game.wasm.br'), 'https://g.test/x/Build/Game.wasm.br');
  assert.equal(findBuildUrl('nothing here'), undefined);
});

test('strips banner HTML', () => {
  assert.equal(plainText('<b>Unable</b> to   parse'), 'Unable to parse');
});

test('clip leaves short strings alone', () => {
  assert.equal(clip('abc', 5), 'abc');
  assert.equal(clip(null, 5), '');
});

test('unreplaced template tags or empty values turn reporting off', () => {
  assert.equal(isUsable(config), true);
  assert.equal(isUsable({ apiUrl: '{{{ LUMALENS_API_URL }}}', projectKey: 'k' }), false);
  assert.equal(isUsable({ apiUrl: '', projectKey: 'k' }), false);
  assert.equal(isUsable({ apiUrl: 'https://x', projectKey: '' }), false);
  assert.equal(isUsable(undefined), false);
});

test('reporter POSTs to /bugs with the project key and no trailing slash', () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  assert.equal(r.report({ message: 'boom' }), true);
  assert.equal(calls.length, 0, 'queued, not sent yet');
  assert.equal(r.flush(), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.example.test/bugs');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.keepalive, true);
  assert.equal(calls[0].init.headers['x-lumalens-key'], 'llk_test.secret');
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
});

test('a download error message gets its failing URL, and the same file is reported once', () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  r.report({ message: 'Failed to download file Build/Game.data' });
  r.report({ message: 'Error: Failed to download file Build/Game.data (HTTP 404)' });
  r.flush();
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].body.description, /Also seen/, 'the duplicate is dropped, not listed');
  assert.equal(calls[0].body.envSnapshot.failingUrl, 'Build/Game.data');
  assert.equal(calls[0].body.envSnapshot.failure, 'missing-file');
});

test('a compression error is not turned into a missing-file report', () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  r.report({ message: BROTLI_MESSAGE });
  r.flush();
  assert.equal(calls[0].body.envSnapshot.failure, 'compression');
  assert.equal(calls[0].body.envSnapshot.failingUrl, undefined);
  assert.equal(calls[0].body.title, 'WebGL build served without the right Content-Encoding');
});

test('loader 404 and the later "did not load" message are one report', () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  const url = 'https://g.test/Build/Game.loader.js';
  r.report({ message: 'Failed to load ' + url, failingUrl: url });
  r.report({ message: 'Unity loader script did not load', failingUrl: url });
  r.flush();
  assert.equal(calls.length, 1);
});

// The sequence a real Unity 6.6 Brotli build produced in headless Edge when served without
// Content-Encoding: the still-compressed framework.js throws first, Unity explains afterwards.
test('one broken build is one report, led by the error that explains it', () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  r.report({ message: 'Uncaught SyntaxError: Invalid or unexpected token', phase: 'script' });
  r.banner()('Unable to parse Build/build.framework.js.br!If using custom web server, verify that web server is sending .br files with HTTP Response Header "Content-Encoding: br".', 'error');
  r.report({ message: 'SyntaxError: Invalid or unexpected token' });
  r.flush();
  assert.equal(calls.length, 1);
  const body = calls[0].body;
  assert.equal(body.title, 'WebGL build served without the right Content-Encoding');
  assert.equal(body.envSnapshot.failure, 'compression');
  assert.match(body.description, /Also seen while loading:\n- Uncaught SyntaxError: Invalid or unexpected token\n- SyntaxError: Invalid or unexpected token/);
});

test('Unity 6.6 "still brotli-compressed" wording counts as compression', () => {
  assert.equal(classify('Failed to parse binary data file Build/build.data.br (with "Content-Type: application/octet-stream"), because it is still brotli-compressed.').kind, 'compression');
});

test('mostSpecific keeps the earliest failure on a tie', () => {
  const a = { message: 'first' };
  const b = { message: 'second' };
  assert.equal(mostSpecific([a, b]), a);
});

test('the batch is scheduled once and sent by the scheduled flush', () => {
  const { calls, send } = stubSend();
  const scheduled = [];
  const r = createReporter(config, { send, schedule: (fn, ms) => scheduled.push({ fn, ms }) });
  r.report({ message: 'a' });
  r.report({ message: 'b' });
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 1500);
  scheduled[0].fn();
  assert.equal(calls.length, 1);
  r.report({ message: 'later, separate failure' });
  assert.equal(scheduled.length, 2, 'a new batch after the first was sent');
});

test('a batch pending when Unity starts is dropped', async () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  r.report({ message: 'transient warning-ish error' });
  await r.watch(Promise.resolve({}));
  assert.equal(r.flush(), false);
  assert.equal(calls.length, 0);
});

test(`at most ${MAX_REPORTS_PER_PAGE} reports per page`, () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  for (let i = 0; i < 10; i++) {
    r.report({ message: 'error ' + i });
    r.flush();
  }
  assert.equal(calls.length, MAX_REPORTS_PER_PAGE);
});

test('banner reports errors only and still calls the page banner', () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  const shown = [];
  const banner = r.banner((msg, type) => shown.push(type));
  banner('MIME type warning', 'warning');
  banner(BROTLI_MESSAGE, 'error');
  r.flush();
  assert.deepEqual(shown, ['warning', 'error']);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0].body.description, /MIME type warning/);
});

test('a throwing page banner does not break reporting', () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  r.banner(() => { throw new Error('page bug'); })('x', 'error');
  r.flush();
  assert.equal(calls.length, 1);
});

test('watch reports a rejection, records progress, and rethrows', async () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  r.progress()(0.73);
  await assert.rejects(r.watch(Promise.reject(new Error('Unity failed'))), /Unity failed/);
  r.flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.envSnapshot.phase, 'createUnityInstance');
  assert.equal(calls[0].body.envSnapshot.progress, 0.73);
});

test('nothing is reported once Unity has started', async () => {
  const { calls, send } = stubSend();
  const r = createReporter(config, manual({ send }));
  await r.watch(Promise.resolve({}));
  assert.equal(r.isStarted(), true);
  assert.equal(r.report({ message: 'late error' }), false);
  assert.equal(calls.length, 0);
});

test('unusable config never sends, and a throwing fetch never escapes', () => {
  const sent = [];
  const off = createReporter({ apiUrl: '', projectKey: '' }, manual({ send: () => sent.push(1) }));
  assert.equal(off.report({ message: 'x' }), false);
  assert.equal(sent.length, 0);

  const logs = [];
  const broken = createReporter(config, manual({ send: () => { throw new TypeError('Failed to fetch'); }, log: (l) => logs.push(l) }));
  broken.report({ message: 'x' });
  assert.equal(broken.flush(), false);
  assert.ok(logs.some((l) => l.includes('Failed to fetch')));
});

test('a rejected fetch (CORS, offline) is logged, not thrown', async () => {
  const logs = [];
  const r = createReporter(config, manual({ send: () => Promise.reject(new TypeError('Failed to fetch')), log: (l) => logs.push(l) }));
  r.report({ message: 'x' });
  r.flush();
  await new Promise((done) => setTimeout(done, 0));
  assert.ok(logs.some((l) => l.startsWith('[LumaLens] Load failure not reported')));
});

test('dedupe key prefers the failing URL', () => {
  assert.equal(dedupeKey({ message: 'a', failingUrl: 'u' }), 'url:u');
  assert.equal(dedupeKey({ message: 'b', failingUrl: 'u' }), 'url:u');
});

/** A minimal window for install(): fetch answers from `responses` by URL suffix. */
function fakeWindow(responses) {
  const reports = [];
  const listeners = {};
  const w = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    setTimeout: () => {},
    fetch(url, init) {
      if (String(url).endsWith('/bugs')) {
        reports.push(JSON.parse(init.body));
        return Promise.resolve({ ok: true, status: 201 });
      }
      const hit = Object.keys(responses).find((suffix) => String(url).endsWith(suffix));
      const r = responses[hit];
      if (r instanceof Error) return Promise.reject(r);
      return Promise.resolve({ ok: r.status < 300, status: r.status, statusText: r.statusText ?? '', url: String(url) });
    },
  };
  return { w, reports, listeners };
}
const tick = () => new Promise((done) => setTimeout(done, 0));

test('isBuildFile matches only the files Unity downloads', () => {
  assert.ok(isBuildFile('http://g.test/Build/build.data.br'));
  assert.ok(isBuildFile('http://g.test/x/Build/build.wasm'));
  assert.ok(isBuildFile('http://g.test/Build/build.framework.js.gz?v=2'));
  assert.ok(!isBuildFile('http://g.test/TemplateData/style.css'));
  assert.ok(!isBuildFile('https://api.example.test/bugs'));
  assert.ok(!isBuildFile('http://g.test/StreamingAssets/level.json'));
});

// The sequence a real Unity 6.6 build produced in headless Edge with Build/build.data.br missing:
// the 404 is only visible to fetch; Unity then rejects with 'Unknown data format (id="not found")'.
test('a 404 on a build file seen by fetch leads the report, with its URL', async () => {
  const { w, reports } = fakeWindow({ '/Build/build.data.br': { status: 404, statusText: 'Not Found' } });
  const r = install(w, { ...config, stallSeconds: 0 });
  const res = await w.fetch('http://g.test/Build/build.data.br');
  assert.equal(res.status, 404, "the page still gets fetch's own response");
  await tick();
  r.report({ message: 'Unknown data format (id="not found")' });
  r.flush();
  await tick();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].title, 'WebGL build file failed to load: build.data.br');
  assert.equal(reports[0].envSnapshot.failure, 'missing-file');
  assert.equal(reports[0].envSnapshot.failingUrl, 'http://g.test/Build/build.data.br');
  assert.match(reports[0].description, /^HTTP 404 Not Found for http:\/\/g\.test\/Build\/build\.data\.br/);
  assert.match(reports[0].description, /Also seen while loading:\n- Unknown data format/);
});

test('fetch errors on build files are reported and still reach the page', async () => {
  const { w, reports } = fakeWindow({ '/Build/build.wasm.br': new TypeError('Failed to fetch') });
  const r = install(w, { ...config, stallSeconds: 0 });
  await assert.rejects(w.fetch('http://g.test/Build/build.wasm.br'), /Failed to fetch/);
  await tick();
  r.flush();
  await tick();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].envSnapshot.failingUrl, 'http://g.test/Build/build.wasm.br');
});

test('successful downloads, other URLs and our own reports are not reported', async () => {
  const { w, reports } = fakeWindow({
    '/Build/build.data.br': { status: 200 },
    '/api/scores': { status: 500 },
  });
  const r = install(w, { ...config, stallSeconds: 0 });
  await w.fetch('http://g.test/Build/build.data.br');
  await w.fetch('http://g.test/api/scores');
  await tick();
  assert.equal(r.flush(), false);
  assert.equal(reports.length, 0);
});

test('without a usable config, fetch is left untouched', () => {
  const { w } = fakeWindow({});
  const before = w.fetch;
  install(w, { apiUrl: '', projectKey: '' });
  assert.equal(w.fetch, before);
});

test('init without a window returns a working reporter', () => {
  const r = LumaLensLoader.init(config);
  assert.equal(typeof r.report, 'function');
});
