# LumaLens Unity client (Week 13)

Reference engine client for LumaLens, packaged as a Unity package (`com.lumalens.client`). It sends bug reports to the LumaLens API (`POST /bugs`, see [`docs/openapi.yaml`](../docs/openapi.yaml)) from both Editor sessions and builds:

- **Manual reports** from game code: `BugReporter.Report(...)`.
- **Automatic capture** (`source: auto`) of `Debug.LogError`, exceptions and failed asserts.
- **`runContext`** (`editor` / `build`), `platform`, `scene`, `buildVersion` filled in for you.
- **`envSnapshot`**: Unity version, OS, graphics API, GPU, quality level, render pipeline asset, FPS, target frame rate, vSync, locale, screen size. Compare an editor report with a build report to see what differs.
- **Attachments**: a screenshot and the tail of `Player.log` on manual reports and exceptions, uploaded to S3 through `POST /uploads`.

Tested with Unity **6000.6.5f1** (URP). Needs Unity 6.

## Install

In the game project: **Window → Package Manager → + → Install package from git URL**:

```
https://github.com/AkioAfif/LumaLens.git?path=unity-client
```

Add `#feat/unity-client` (or a tag) to the end to pin a branch. While developing the client itself, use **Install package from disk** and pick `unity-client/package.json` instead, so edits show up immediately.

## Set up

1. Create a `Resources` folder anywhere under `Assets` (for example `Assets/_Project/Resources`).
2. In it: **Create → LumaLens → Config**, and keep the name **`LumaLensConfig`**.
3. Fill in:
   - **Api Url**: the Function URL from the lab session, without a trailing `/`.
   - **Api Key**: this game's **project key** (`llk_…`). Create a project with the admin key (`POST /projects`, see [the lab guide, Step 4.4](../docs/lab-guide.md)) and paste the `projectKey` it returns. It's shown only once; if you lose it, rotate it with `POST /projects/<id>/key`. Never put the admin key here.
4. Press Play. The Console shows `[LumaLens] Sent "..." (201)` for every report. Every report lands in that project; read them with `GET /projects/<id>/bugs` and the admin key.

A `401` in the Console means the key is wrong, was rotated, or its project was deleted.

The config loads before the first scene, so errors thrown in the first `Awake` are captured too. Nothing else needs to be in the scene.

| Setting | Default | Notes |
|---|---|---|
| Build Version Override | empty | Empty uses `Application.version` (Player Settings → Version) |
| Auto Capture | on | Errors, exceptions, asserts |
| Send From Editor | on | Needed for the editor vs build diff |
| Max Reports Per Minute | 10 | Extra reports are dropped |
| Attach Screenshot | on | Manual reports and exceptions only |
| Attach Log | on | Manual reports and exceptions only; not on WebGL |
| Screenshot Max Size | 1920 | Long side in pixels; larger screens are scaled down |
| Verbose Logging | on | One Console line per report sent |

## Manual reports

```csharp
using LumaLens;

BugReporter.Report("Buildings not see-through", Severity.High, "Roof stays opaque in the build", player.position);
// 2D games: BugReporter.Report(title, Severity.Medium, null, player.position, CoordSpace.TwoD);
```

## How auto capture behaves

- Each distinct message + stack trace is sent **once per session**, so an error in `Update()` does not send 60 reports a second.
- Exceptions are sent as severity `high`, errors and asserts as `medium`. Change it later with `PUT /bugs/{id}` and the admin key.
- The client's own messages start with `[LumaLens]` and are never captured. Failed sends are logged as **warnings** for the same reason.
- Reports are built on the main thread, so errors from worker threads are captured too.

## Attachments

Manual reports and exceptions also upload a screenshot and a log tail. Plain `Debug.LogError` calls and failed asserts don't, so a noisy error doesn't upload a screenshot every time.

1. **Screenshot**: taken at the end of the frame the report was raised in, before the report is sent. PNG, scaled down so the long side is at most **Screenshot Max Size** (1920 by default, so a 1080p screen is uploaded as-is).
2. `POST /bugs` stores the report and returns its `id`.
3. **Log**: the last 100 KB of `Player.log` (`Editor.log` in the Editor; whatever `Application.consoleLogPath` points to), starting on a whole line. It is read after the report is stored, so it contains the error. The project key is replaced with `***` if it ever appears.
4. For each file: `POST /uploads` presigns an S3 URL, then the client PUTs the bytes straight to S3 with the returned `Content-Type` (the project key is not sent to S3).
5. `PUT /bugs/{id}` stores `screenshotKey` (`screenshots/<projectId>/<id>.png`) and `logKey` (`logs/<projectId>/<id>.txt`). These three calls are exactly the ones a write-only project key may make.

The Console shows `[LumaLens] Attached screenshot, log to <id>` when it worked. Any failure (no `BUCKET_NAME` on the Lambda, S3 rejecting the upload, a timeout) is a `[LumaLens]` **warning** and only skips that file: the report itself is already stored.

Skipped automatically:
- **Screenshot** in a batch-mode Editor (`-batchmode`, as in CI tests) and without a graphics device (`-nographics`).
- **Log** on WebGL, which has no log file.

**Direct3D 12** (Unity 6's default graphics API on Windows): Unity's screen capture returns nothing there. Tested on 6000.6.5f1; `CaptureScreenshotAsTexture`, `CaptureScreenshotIntoRenderTexture` and `CaptureScreenshot` all fail. The client then renders the game's cameras into a texture instead. With URP/HDRP that is `Camera.main` and its camera stack. The picture is the same, except that **Screen Space - Overlay** canvases are missing, and the Console says so once per session. If you need UI in screenshots, use a Screen Space - Camera canvas, or put Direct3D 11 first in Player Settings → Other Settings → Graphics APIs for Windows.

**Privacy:** `Player.log` can contain local file paths, the Windows user name and anything the game logs. Turn **Attach Log** off if that matters for your players.

## Limits

- **The project key ships inside the build** and can be extracted. It is write-only for its own project: whoever extracts it can send reports to that project, but can't read any reports or touch other projects. If a key leaks, rotate it (`POST /projects/<id>/key`) and ship the new one; other projects are unaffected. Per-user login is future work (see the design brief).
- **WebGL builds** call the API from the browser, so the Function URL needs CORS ([lab guide, Step 3](../docs/lab-guide.md); check with `npm run test:cors`). If the build never starts, the in-game client can't report it: add the [WebGL loader snippet](../webgl-snippet/README.md) for load failures.
- iOS and other platforms the API has no value for are skipped with a warning.
- **WebGL screenshots** call `POST /uploads` and PUT to S3 from the browser too: the same Function URL CORS, plus the bucket's CORS rule (already in `infra/s3-bucket.yaml`).
- No offline retry queue: a report or upload that fails is not retried.

## Demo

Package Manager → LumaLens Client → **Samples → Demo → Import**. Add `LumaLensDemo` to any GameObject and press Play: the buttons send a manual report, log an error, throw an exception and trigger the `float.Parse` locale bug.

## Tests

EditMode tests cover the JSON body (fields left out when unset, limits, locale-independent numbers), platform mapping, the dedup/rate limit, reading the API responses, the log tail (whole lines, locked file, key redaction), which reports get attachments, and screenshot scaling. The upload itself is covered end to end by `npm run test:unity-e2e`. To run them in a game project, add the package to `testables` in `Packages/manifest.json`:

```json
"testables": ["com.lumalens.client"]
```

then **Window → General → Test Runner → EditMode → Run All**.
