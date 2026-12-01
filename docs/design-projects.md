# Design: Projects (multi-project LumaLens)

Status: **accepted** · Branch: `feat/projects`

## Goal

Today every bug report goes into one table under one API key, so reports from different games are mixed together. This change adds a **Project** entity:

- A developer creates a project (name and engine) and gets a **project key**.
- They put that key in the game's LumaLens config (Unity's `LumaLensConfig.apiKey`, later Godot).
- Every report the game sends lands in that project automatically. The project shows when it last received a report and from which build, so it "stays up to date" as the developer keeps building. Nothing is uploaded except reports.
- A later dashboard (`feat/dashboard`) lists projects and their bugs.

Not in scope: user accounts and teams (still out of scope per the design brief), the dashboard itself, presigned GET for screenshots (that comes with the dashboard), and the Godot client.

## Two kinds of credentials

| Credential | Header | Who holds it | What it can do |
|---|---|---|---|
| **Admin key** | `x-lumalens-admin-key` | The developer, in the dashboard or scripts. Lambda env var `LUMALENS_ADMIN_KEY` | Everything: manage projects, read, update and delete any bug |
| **Project key** | `x-lumalens-key` (unchanged header) | Shipped inside game builds | **Write-only** for its own project: create bugs, presign uploads, attach upload keys |

Why the project key is write-only: it ships inside builds and can be extracted (design brief, section 6). Anyone who pulls it out of a build can send reports to that one project, but can't read reports or touch any other project. A leaked key is fixed by rotating that project's key, without affecting other projects.

`LUMALENS_KEY` goes away. The Unity client keeps using the `x-lumalens-key` header, so it only needs the new key value, not a code change.

### Project key format

`llk_<projectId>.<secret>`, where `secret` is 32 random bytes in base64url.

- The Lambda parses `projectId` out of the key, does one `GetItem` on the project, and compares `sha256(secret)` with the stored `keyHash` in constant time (as `isAuthorized` does today).
- Only the hash is stored. The full key is returned **once**, when the project is created or its key is rotated.
- No GSI is needed for the key lookup.

## Data model

### New table `LumaLensProjects` (partition key `id`, on-demand)

| Field | Type | Rules |
|---|---|---|
| `id` | string | UUID, set by the server |
| `name` | string | required, 1–60 chars |
| `engine` | enum | `unity`, `godot`, `unreal`, `web` (required) |
| `description` | string | optional, max 500 |
| `keyHash` | string | sha256 of the key secret. **Never returned by the API** |
| `keyHint` | string | last 4 chars of the key, so the dashboard can show `llk_…a1B2` |
| `reportCount` | number | incremented on every `POST /bugs` |
| `lastReportAt` | string | ISO 8601, set on every `POST /bugs` |
| `lastBuildVersion` | string | `buildVersion` of the latest report |
| `createdAt`, `updatedAt` | string | ISO 8601, set by the server |

### Changes to `LumaLensReports`

- New attribute **`projectId`** (UUID). The server sets it from the project key, and the client never sends it: a `projectId` in the `POST /bugs` body is rejected, like `id` today.
- New GSI **`byProject`**: partition key `projectId`, sort key `createdAt`, projection ALL. `GET /projects/{id}/bugs` uses a `Query` (newest first, `ScanIndexForward: false`) instead of scanning the whole table.

Both tables are defined in `infra/dynamodb-table.yaml` (same stack `lumalens-table`, created by CloudFormation as LabRole). There's no migration because the sandbox deletes everything at the end of each session.

## Routes

### Admin key (`x-lumalens-admin-key`)

| Method | Path | Success | Errors |
|---|---|---|---|
| `POST` | `/projects` | 201 `{ project, projectKey }` | 400 |
| `GET` | `/projects` | 200 `{ items, count }`, most recent report first | — |
| `GET` | `/projects/{id}` | 200 project | 404 |
| `PUT` | `/projects/{id}` | 200 project (`name`, `description`) | 400, 404 |
| `DELETE` | `/projects/{id}` | 204 | 404, **409 `project_not_empty`** if it still has bugs |
| `POST` | `/projects/{id}/key` | 201 `{ projectKey }`, the old key stops working at once | 404 |
| `GET` | `/projects/{id}/bugs` | 200 `{ items, count }`, newest first, max 500. Filters: `?status=`, `?buildVersion=`, `?runContext=` | 400, 404 |
| `GET` | `/bugs/{id}` | 200 item | 404 |
| `PUT` | `/bugs/{id}` | 200 item (`status`, `severity`, `description`, `screenshotKey`, `logKey`) | 400, 404 |
| `DELETE` | `/bugs/{id}` | 204 | 404 |

The global `GET /bugs` (a Scan over all projects) is removed. Bugs are always listed per project.

### Project key (`x-lumalens-key`)

| Method | Path | Success | Errors |
|---|---|---|---|
| `POST` | `/bugs` | 201 item, with `projectId` from the key. Also updates the project's `reportCount`, `lastReportAt` and `lastBuildVersion` | 400 |
| `POST` | `/uploads` | 201 `{ uploadUrl, key, contentType, expiresIn }` | 400, 404 if the bug doesn't exist **or belongs to another project** |
| `PUT` | `/bugs/{id}` | 200 item. Only `screenshotKey` and `logKey` | 400, 404 (same rule as above) |

Any other route with a project key returns **403 `forbidden`**. A missing or wrong key on any route returns 401. If a request sends both headers, the admin key wins.

S3 object keys get the project in their path: `screenshots/<projectId>/<bugId>.png` and `logs/<projectId>/<bugId>.txt`. That keeps a project's files together and lets a later cleanup delete one prefix. The `logs/` lifecycle rule still matches.

## Lambda environment variables

| Variable | Value |
|---|---|
| `TABLE_NAME` | `LumaLensReports` |
| `PROJECTS_TABLE_NAME` | `LumaLensProjects` (new) |
| `LUMALENS_ADMIN_KEY` | generated admin key (replaces `LUMALENS_KEY`; set in the console only) |
| `BUCKET_NAME` | `lumalens-shots-542230` |

## What else changes on this branch

- `backend/src`: auth (admin and project keys), project CRUD, project-scoped bug routes, the `POST /bugs` side update, S3 key layout. Unit tests in `backend/test` for every route and both key types, including cross-project access returning 404.
- `infra/dynamodb-table.yaml`: second table and the `byProject` GSI.
- `docs/openapi.yaml`: new routes and the two security schemes.
- `scripts/test-crud.mjs`: takes `LUMALENS_ADMIN_KEY`, creates a project, runs the cycle with its project key, checks the 403 and cross-project cases, then deletes the bugs and the project.
- `scripts/unity-e2e/run.mjs`: creates a temporary project with the admin key and passes its project key to Unity as `LUMALENS_KEY`. The E2E C# code doesn't change.
- `README.md`, `docs/lab-guide.md`, `unity-client/README.md`: new env vars, the "create a project, paste its key" setup step.
- The design brief and the architecture diagram are updated in a separate docs branch.

## Decisions

1. **The project key is write-only.** A game build can't read any reports, not even its own project's.
2. **Deleting a project that still has bugs returns 409 `project_not_empty`.** There is no cascade delete: the bugs have to be deleted first.
3. **One admin key for now**, with no user accounts. Cognito or per-user login is future work.
