/*
 * LumaLens WebGL loader snippet.
 *
 * Reports "the game won't load" to LumaLens from the page itself, before Unity runs, because the
 * in-game client (com.lumalens.client) can't report anything if Unity never starts. It catches:
 *   - a 404 (or other failure) on the loader, .data, .wasm or .framework.js files,
 *   - a server that serves a Brotli/gzip build without the right Content-Encoding header,
 *   - createUnityInstance() rejecting, and script errors while the page is loading,
 *   - optionally, a load that never finishes.
 *
 * Usage: see ../index.html and webgl-snippet/README.md. Every step is wrapped so that a LumaLens
 * problem (bad config, API down, CORS) can never break or slow down loading the game.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LumaLensLoader = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LOG_PREFIX = '[LumaLens]';

  // Limits mirror backend/src/validation.ts. Longer values are cut, not rejected.
  var TITLE_MAX = 120;
  var DESCRIPTION_MAX = 2000;
  var BUILD_VERSION_MAX = 32;
  var MAX_REPORTS_PER_PAGE = 3;
  var DEFAULT_STALL_SECONDS = 120;

  /** Cuts s to max characters, ending with an ellipsis when it was longer. */
  function clip(s, max) {
    s = String(s == null ? '' : s);
    return s.length <= max ? s : s.slice(0, max - 1) + '…';
  }

  /** Text of an error-ish value: Error, string, Unity's message string, or anything else. */
  function messageOf(value) {
    if (value == null) return 'Unknown error';
    if (typeof value === 'string') return value;
    if (value.message) return String(value.message);
    try {
      return JSON.stringify(value);
    } catch (e) {
      return String(value);
    }
  }

  /** Strips HTML tags: Unity's banner messages contain markup. */
  function plainText(s) {
    return String(s).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  }

  /**
   * Names the failure so reports group well. `kind` is one of:
   * compression, missing-file, loader-missing, webgl-unsupported, out-of-memory, stalled, error.
   */
  function classify(message, failingUrl) {
    var m = String(message || '');
    if (/Content-Encoding|Unable to parse .*\.(br|gz|unityweb)\b|decompressionFallback/i.test(m)) {
      return { kind: 'compression', title: 'WebGL build served without the right Content-Encoding' };
    }
    if (/createUnityInstance is not defined|Unity loader script did not load/i.test(m)) {
      return { kind: 'loader-missing', title: 'WebGL loader script did not load' };
    }
    if (failingUrl) {
      return { kind: 'missing-file', title: 'WebGL build file failed to load: ' + fileName(failingUrl) };
    }
    if (/WebGL.*(not supported|unavailable)|does not support WebGL/i.test(m)) {
      return { kind: 'webgl-unsupported', title: 'Browser does not support WebGL' };
    }
    if (/out of memory|Out of memory|memory access out of bounds|Cannot enlarge memory/i.test(m)) {
      return { kind: 'out-of-memory', title: 'WebGL build ran out of memory while loading' };
    }
    if (/^WebGL load stalled/.test(m)) {
      return { kind: 'stalled', title: m };
    }
    return { kind: 'error', title: 'WebGL load failed: ' + m };
  }

  /**
   * The build file a message is about, if any. Unity downloads .data/.wasm/.framework.js with fetch,
   * so a 404 there only shows up as text such as "Failed to download file Build/x.data".
   */
  function findBuildUrl(message) {
    var m = /(?:https?:\/\/\S+\/)?Build\/[^\s"'!,)]+?\.(?:data|wasm|js|symbols\.json)(?:\.br|\.gz|\.unityweb)?(?=[\s"'!,).]|$)/.exec(String(message || ''));
    return m ? m[0] : undefined;
  }

  function fileName(url) {
    var s = String(url).split(/[?#]/)[0];
    return s.slice(s.lastIndexOf('/') + 1) || s;
  }

  /** The page URL without query string and fragment, which can hold tokens. */
  function pageUrl(loc) {
    if (!loc) return undefined;
    return String(loc.origin || '') + String(loc.pathname || '');
  }

  /** Browser facts that help explain a load failure. Missing values are left out. */
  function envSnapshot(env) {
    env = env || {};
    var nav = env.navigator || {};
    var scr = env.screen || {};
    var snapshot = {
      userAgent: nav.userAgent,
      language: nav.language,
      hardwareConcurrency: nav.hardwareConcurrency,
      deviceMemory: nav.deviceMemory,
      screen: scr.width && scr.height ? scr.width + 'x' + scr.height : undefined,
      devicePixelRatio: env.devicePixelRatio,
      webgl: env.webgl,
      pageUrl: pageUrl(env.location),
    };
    var out = {};
    Object.keys(snapshot).forEach(function (k) {
      if (snapshot[k] !== undefined && snapshot[k] !== null && snapshot[k] !== '') out[k] = snapshot[k];
    });
    return out;
  }

  /** Which WebGL version the browser can create: "webgl2", "webgl" or "none". */
  function detectWebGL(doc) {
    try {
      var canvas = doc.createElement('canvas');
      if (canvas.getContext('webgl2')) return 'webgl2';
      if (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) return 'webgl';
      return 'none';
    } catch (e) {
      return undefined;
    }
  }

  /**
   * POST /bugs body for one failure. `failure` is { message, stack?, failingUrl?, phase?, progress? }.
   * Matches BugReportCreate in backend/src/validation.ts.
   */
  function buildPayload(failure, config, env) {
    var message = plainText(messageOf(failure.message));
    var named = classify(message, failure.failingUrl);
    var lines = [message];
    if (failure.failingUrl && message.indexOf(failure.failingUrl) === -1) lines.push('Failing URL: ' + failure.failingUrl);
    if (failure.stack) lines.push('', String(failure.stack));

    var snapshot = envSnapshot(env);
    snapshot.failure = named.kind;
    if (failure.failingUrl) snapshot.failingUrl = failure.failingUrl;
    if (failure.phase) snapshot.phase = failure.phase;
    if (typeof failure.progress === 'number') snapshot.progress = Math.round(failure.progress * 100) / 100;

    return {
      title: clip(named.title, TITLE_MAX),
      description: clip(lines.join('\n'), DESCRIPTION_MAX),
      severity: 'crash',
      source: 'auto',
      engine: 'unity',
      runContext: 'build',
      buildVersion: clip(String(config.buildVersion || '').trim() || 'unknown', BUILD_VERSION_MAX),
      platform: 'webgl',
      envSnapshot: snapshot,
    };
  }

  /** Same failure seen twice (for example the loader 404 and then "createUnityInstance is not defined"). */
  function dedupeKey(failure) {
    if (failure.failingUrl) return 'url:' + failure.failingUrl;
    return 'kind:' + classify(plainText(messageOf(failure.message)), null).kind + ':' + plainText(messageOf(failure.message));
  }

  /** True when config has what's needed to send, ignoring unreplaced Unity template tags. */
  function isUsable(config) {
    function ok(v) {
      return typeof v === 'string' && v.trim() !== '' && v.indexOf('{{{') === -1;
    }
    return !!config && ok(config.apiUrl) && ok(config.projectKey);
  }

  /**
   * The reporting state for one page. `send(url, init)` is fetch in the browser and a stub in tests.
   * Returns the public LumaLensLoader API.
   */
  function createReporter(config, deps) {
    deps = deps || {};
    var send = deps.send;
    var getEnv = deps.env || function () { return {}; };
    var log = deps.log || function () {};
    var seen = {};
    var sentCount = 0;
    var started = false;
    var lastProgress = 0;
    var phase = 'loading';
    var usable = isUsable(config);

    if (!usable) log(LOG_PREFIX + ' apiUrl or projectKey not set; load failures will not be reported.');

    function report(failure) {
      try {
        if (started || !usable || !send) return false;
        if (failure.phase === undefined) failure.phase = phase;
        // A compression error also names a file, but it's a server problem, not a missing file.
        if (!failure.failingUrl && classify(plainText(messageOf(failure.message)), null).kind !== 'compression') {
          failure.failingUrl = findBuildUrl(plainText(messageOf(failure.message)));
        }
        if (failure.progress === undefined) failure.progress = lastProgress;
        var key = dedupeKey(failure);
        if (seen[key]) return false;
        seen[key] = true;
        if (sentCount >= MAX_REPORTS_PER_PAGE) return false;
        sentCount += 1;

        var body = JSON.stringify(buildPayload(failure, config, getEnv()));
        var url = String(config.apiUrl).trim().replace(/\/+$/, '') + '/bugs';
        var result = send(url, {
          method: 'POST',
          keepalive: true,
          headers: { 'content-type': 'application/json', 'x-lumalens-key': String(config.projectKey).trim() },
          body: body,
        });
        if (result && typeof result.then === 'function') {
          result.then(function (res) {
            if (res && res.status === 201) log(LOG_PREFIX + ' Reported load failure (201).');
            else log(LOG_PREFIX + ' Load failure not reported: HTTP ' + (res && res.status));
          }, function (err) {
            log(LOG_PREFIX + ' Load failure not reported: ' + messageOf(err));
          });
        }
        return true;
      } catch (e) {
        log(LOG_PREFIX + ' Load failure not reported: ' + messageOf(e));
        return false;
      }
    }

    return {
      /** Reports one failure now. Returns true if a request was sent. */
      report: report,

      /** Unity's showBanner callback: reports errors, then passes every message on to `next` if given. */
      banner: function (next) {
        return function (msg, type) {
          if (type === 'error') report({ message: msg });
          if (typeof next === 'function') {
            try {
              next(msg, type);
            } catch (e) { /* the page's own banner must not stop reporting */ }
          }
        };
      },

      /** Progress callback for createUnityInstance. Calls `next` too, if given. */
      progress: function (next) {
        return function (p) {
          if (typeof p === 'number') lastProgress = p;
          if (typeof next === 'function') next(p);
        };
      },

      /**
       * Watches the createUnityInstance promise: a rejection is reported (then rethrown, so the
       * page's own .catch still runs); success stops all reporting, because the in-game client
       * takes over from there.
       */
      watch: function (promise) {
        phase = 'createUnityInstance';
        return promise.then(function (instance) {
          started = true;
          lastProgress = 1;
          return instance;
        }, function (err) {
          report({ message: messageOf(err), stack: err && err.stack });
          throw err;
        });
      },

      /** Marks Unity as running: nothing is reported after this. */
      started: function () {
        started = true;
      },

      /** For tests and the page's own checks. */
      isStarted: function () {
        return started;
      },
      sentCount: function () {
        return sentCount;
      },
    };
  }

  /** Browser entry point: creates the reporter and hooks window errors. Never throws. */
  function init(config) {
    var w = typeof window !== 'undefined' ? window : null;
    var reporter = createReporter(config || {}, {
      send: w && typeof w.fetch === 'function' ? function (url, opts) { return w.fetch(url, opts); } : null,
      env: function () {
        return {
          navigator: w && w.navigator,
          screen: w && w.screen,
          devicePixelRatio: w && w.devicePixelRatio,
          location: w && w.location,
          webgl: w && w.document ? detectWebGL(w.document) : undefined,
        };
      },
      log: function (line) {
        if (w && w.console) w.console.warn(line);
      },
    });
    if (!w) return reporter;

    try {
      // Capture phase: a failed <script> fires 'error' on the element, which doesn't bubble to
      // window.onerror. Only scripts count: a broken image or stylesheet doesn't stop the game loading.
      w.addEventListener('error', function (event) {
        var target = event && event.target;
        if (target && target !== w && target.tagName) {
          if (String(target.tagName).toUpperCase() === 'SCRIPT' && target.src) {
            reporter.report({ message: 'Failed to load ' + target.src, failingUrl: target.src, phase: 'script' });
          }
          return;
        }
        if (event && event.message) {
          reporter.report({ message: event.message, stack: event.error && event.error.stack, phase: 'script' });
        }
      }, true);
      w.addEventListener('unhandledrejection', function (event) {
        var reason = event && event.reason;
        reporter.report({ message: messageOf(reason), stack: reason && reason.stack });
      });

      var stallSeconds = config && typeof config.stallSeconds === 'number' ? config.stallSeconds : DEFAULT_STALL_SECONDS;
      if (stallSeconds > 0 && typeof w.setTimeout === 'function') {
        w.setTimeout(function () {
          if (!reporter.isStarted()) {
            reporter.report({ message: 'WebGL load stalled: Unity did not start within ' + stallSeconds + ' s' });
          }
        }, stallSeconds * 1000);
      }
    } catch (e) {
      reporter.report({ message: messageOf(e) });
    }
    return reporter;
  }

  return {
    init: init,
    // Exposed for tests.
    _internal: {
      clip: clip,
      classify: classify,
      buildPayload: buildPayload,
      createReporter: createReporter,
      dedupeKey: dedupeKey,
      findBuildUrl: findBuildUrl,
      envSnapshot: envSnapshot,
      isUsable: isUsable,
      plainText: plainText,
      MAX_REPORTS_PER_PAGE: MAX_REPORTS_PER_PAGE,
    },
  };
});
