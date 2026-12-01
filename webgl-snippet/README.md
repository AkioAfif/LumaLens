# LumaLens WebGL loader snippet (Week 14)

When a WebGL build doesn't load, Unity never starts, so the in-game client ([`unity-client`](../unity-client/README.md)) can't report anything. This snippet runs in the web page **before** Unity and reports the load failure to LumaLens with `fetch()`:

| Failure | How it's caught | `envSnapshot.failure` |
|---|---|---|
| Brotli/gzip build served without the right `Content-Encoding` header | Unity's error message (`showBanner`) | `compression` |
| `.data`, `.wasm` or `.framework.js` missing (404) or blocked | Unity's error message or the rejected `createUnityInstance` promise; the file URL is taken from the message | `missing-file` |
| The loader script itself missing (404) | The `<script>` element's `error` event | `missing-file`, then `loader-missing` is deduplicated into it |
| Browser without WebGL, out of memory while loading | Unity's error message | `webgl-unsupported`, `out-of-memory` |
| Any other error while loading | `createUnityInstance` rejecting, `window` `error` / `unhandledrejection` | `error` |
| Unity not started after 120 s | Timer (`stallSeconds`, `0` turns it off) | `stalled` |

Each report is `POST /bugs` with the project key:
- **Fields:** `engine: "unity"`, `platform: "webgl"`, `runContext: "build"`, `source: "auto"`, `severity: "crash"`, and `buildVersion` taken from Player Settings → Version.
- **`envSnapshot`:** the failure kind, the failing URL, how far loading got (`progress`, `phase`), `userAgent`, `language`, screen size, `devicePixelRatio`, WebGL support (`webgl2` / `webgl` / `none`), CPU cores, device memory, and the page URL without its query string.

Once Unity has started, the snippet goes quiet and the in-game client takes over.

The snippet can never break the game:
- Every step is wrapped in try/catch, and nothing waits for the network.
- Each failure is reported once, with at most 3 reports per page load.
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

Each time, DevTools → Network shows an `OPTIONS` request and a `POST` to `/bugs` (201). Read the report with `GET /projects/<id>/bugs` and the admin key.

Add your local origin to the Function URL's CORS `AllowOrigins` if you've narrowed it from `"*"`.

## Tests

```powershell
npm run test:webgl
```

`node --test` with no dependencies. The tests cover:
- the payload against the API schema and limits,
- classifying each failure, including Unity's real Brotli message,
- deduplication and the per-page limit,
- that the page's own banner and `.catch` still run,
- that a failing `fetch` never escapes.
