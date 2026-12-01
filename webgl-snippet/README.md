# LumaLens WebGL loader snippet (Week 14)

When a WebGL build doesn't load, Unity never starts, so the in-game client ([`unity-client`](../unity-client/README.md)) can't report anything. This snippet runs in the web page **before** Unity and reports the load failure to LumaLens with `fetch()`:

| Failure | How it's caught | `envSnapshot.failure` |
|---|---|---|
| Brotli/gzip build served without the right `Content-Encoding` header | Unity's error message (`showBanner`) | `compression` |
| `.data`, `.wasm` or `.framework.js` missing (404), blocked or failing | The snippet watches `fetch` (Unity 6 downloads these files with it) and notes any non-2xx response or network error on a `Build/` file, with its URL and HTTP status. Unity's own message for this is unhelpful, e.g. `Unknown data format (id="not found")` | `missing-file` |
| The loader script itself missing (404) | The `<script>` element's `error` event | `missing-file` (the template's own `loader-missing` check is merged into it) |
| Browser without WebGL, out of memory while loading | Unity's error message | `webgl-unsupported`, `out-of-memory` |
| Any other error while loading | `createUnityInstance` rejecting, `window` `error` / `unhandledrejection` | `error` |
| Unity not started after 120 s | Timer (`stallSeconds`, `0` turns it off) | `stalled` |

Each report is `POST /bugs` with the project key:
- **Fields:** `engine: "unity"`, `platform: "webgl"`, `runContext: "build"`, `source: "auto"`, `severity: "crash"`, and `buildVersion` taken from Player Settings → Version.
- **`envSnapshot`:** the failure kind, the failing URL, how far loading got (`progress`, `phase`), `userAgent`, `language`, screen size, `devicePixelRatio`, WebGL support (`webgl2` / `webgl` / `none`), CPU cores, device memory, and the page URL without its query string.

Once Unity has started, the snippet goes quiet and the in-game client takes over.

**One broken build, one report.** A single cause usually raises several errors within milliseconds. For example, a still-compressed `framework.js` throws `SyntaxError: Invalid or unexpected token` twice before Unity explains why. So the snippet collects errors for 1.5 s and sends **one** report, led by the most specific error, in this order: compression, loader missing, missing file, no WebGL, out of memory, stalled, other. The rest are listed under *"Also seen while loading"* in the description. If the player closes the tab first, the report is sent on `pagehide`.

The snippet can never break the game:
- Every step is wrapped in try/catch, and nothing waits for the network.
- The `fetch` watcher returns the page's own promise unchanged. The snippet's own reports use the original `fetch`, so the watcher never sees them.
- The snippet sends at most 3 reports per page load.
- If the API is down or CORS isn't set up, a `[LumaLens]` warning goes to the browser console and the page carries on.

## Needs

- **CORS on the Function URL.** The browser sends a preflight `OPTIONS` request before the real call. See [lab guide, Step 3](../docs/lab-guide.md), and check it with `npm run test:cors`.
- **A project key** (`llk_…`), the same one the game's `LumaLensConfig` uses. It ends up in the page source, like it ends up in the build. It is write-only for its own project; if it leaks, rotate it with `POST /projects/<id>/key`.

## Install (Unity 6)

1. Copy `webgl-snippet/WebGLTemplates/` into your project's `Assets/` folder, so you have `Assets/WebGLTemplates/LumaLens/index.html`.
2. **Edit → Project Settings → Player → Web → Resolution and Presentation → WebGL Template**: pick **LumaLens**.
3. Below the template list, fill in the two template fields:
   - **Lumalens Api Url**: the Function URL, without a trailing `/`.
   - **Lumalens Project Key**: the project key.

   Leave them empty to turn reporting off; the template then works like Unity's Minimal template.
4. Build. The template is Unity's **Minimal** template plus three marked `LumaLens` blocks in `index.html`.

To use the snippet with your own template instead, copy `TemplateData/lumalens-loader.js` into it and add the three marked blocks from `WebGLTemplates/LumaLens/index.html`:
1. Load the script and call `LumaLensLoader.init({ apiUrl, projectKey, buildVersion })` before the Unity loader `<script>`.
2. Check that `createUnityInstance` exists.
3. Wrap the call as `lumalens.watch(createUnityInstance(canvas, { …, showBanner: lumalens.banner(yourBanner) }, lumalens.progress(yourProgress)))`.

## Try a load failure

| To see | Do |
|---|---|
| `compression` | Build with **Compression Format: Brotli** and **Decompression Fallback** off, then serve the folder with `python -m http.server 8000`, which sends `.br` files without `Content-Encoding`. Open `http://localhost:8000` |
| `missing-file` | Rename `Build/<name>.wasm` (or `.data`) and reload |
| `loader-missing` | Rename `Build/<name>.loader.js` and reload |

Each time, DevTools → Network shows an `OPTIONS` request and a `POST` to `/bugs` (201), and the console says `[LumaLens] Reported load failure (201).` Read the report with `GET /projects/<id>/bugs` and the admin key.

**Tested for real** on 1 Dec 2026: a Unity 6000.6.5f1 Brotli build made with this template, loaded in headless Edge 158 from `http://localhost` against the sandbox API.

| Case | Reports | What arrived |
|---|---|---|
| `.br` served without `Content-Encoding` | 1 | `compression`, Unity's "Unable to parse Build/build.framework.js.br!" message, with the two SyntaxErrors listed under it |
| Correctly served build | 0 | Unity started, nothing sent |
| `Build/build.data.br` missing | 1 | `missing-file`, "HTTP 404 Not Found for …/Build/build.data.br" |
| `Build/build.loader.js` missing | 1 | `missing-file`, the loader's URL |

Add your local origin to the Function URL's CORS `AllowOrigins` if you've narrowed it from `"*"`.

## Tests

```powershell
npm run test:webgl
```

`node --test` with no dependencies. The tests cover:
- the payload against the API schema and limits,
- classifying each failure, including Unity's real Brotli message,
- one report per broken build: the error sequences seen in the real browser runs, replayed,
- the `fetch` watcher, against a fake window,
- deduplication and the per-page limit,
- that the page's own banner and `.catch` still run,
- that a failing `fetch` never escapes.
