# LumaLens

Engine-agnostic bug capture for game builds: a small serverless API that game builds and test scripts post bug reports to, so errors that only appear in builds (not the editor) get recorded with their engine, platform, and build context. Reports are grouped by **project**: each game gets its own project key, and every report it sends lands in that project. Cloud Computing course project (AWS Academy sandbox, Track C Serverless).

![LumaLens architecture](docs/architecture.png)

More detail: [docs/architecture.md](docs/architecture.md) · API contract: [docs/openapi.yaml](docs/openapi.yaml)

## Stack

- **Lambda Function URL** (HTTPS endpoint, auth type `NONE`, payload format 2.0), `us-east-1`
- **AWS Lambda** `lumalens-api`: Node.js 20, TypeScript bundled with esbuild, handler `index.handler`, runs as the lab's `LabRole`
- **DynamoDB** tables `LumaLensReports` (partition key `id`, GSI `byProject` on `projectId` + `createdAt`) `LumaLensProjects` (partition key `id`) and `LumaLensUsers` (dashboard accounts, partition key `email`), all on-demand, created with CloudFormation ([`infra/dynamodb-table.yaml`](infra/dynamodb-table.yaml))
- **S3** bucket `lumalens-shots-542230` for screenshots and logs (private, SSE-S3, `logs/` expire after 30 days), created with CloudFormation ([`infra/s3-bucket.yaml`](infra/s3-bucket.yaml)). Clients upload straight to S3 with a presigned PUT URL from `POST /uploads`
- **CloudWatch Logs** for request and error logs
- **zod** for validation, **AWS SDK v3** (`@aws-sdk/lib-dynamodb`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, all bundled into the zip) for data access, **vitest** + **aws-sdk-client-mock** for tests
- Auth: an **admin key** (`x-lumalens-admin-key`, Lambda env var `LUMALENS_ADMIN_KEY`) per-project **project keys** (`x-lumalens-key`), and **dashboard accounts** (email + password, scrypt-hashed, 12-hour bearer session), see [Projects and keys](#projects-and-keys) and [Dashboard accounts](#dashboard-accounts)

### Why a Function URL instead of API Gateway

The design targets **API Gateway HTTP API** in front of the Lambda. AWS Academy blocks it: `apigateway:POST` is denied both for the lab user and for LabRole, in the **Cloud Foundations sandbox** (checked 26 Nov 2026) and in the **Learner Lab** the final version is deployed in (`apigatewayv2:CreateApi` → `AccessDeniedException`, checked 4 Dec 2026). It also denies `dynamodb:CreateTable` for the user, although CloudFormation running as LabRole can create the table.

A **Lambda Function URL** sends the same payload format 2.0 event (`rawPath`, `requestContext.http.method`, headers, query string) that an HTTP API would, so the handler runs unchanged behind either. What the Function URL lacks is API Gateway's stage throttling. The API key check still applies, and the Lambda's 10 s timeout caps runaway calls. Moving to API Gateway later only means creating the HTTP API with the routes below (see [Intended: API Gateway](#intended-api-gateway-http-api)). No code changes.

## Projects and keys

A developer creates a **project** (name and engine) with the admin key and gets a **project key** back. That key goes into the game's LumaLens config (Unity: `LumaLensConfig` → Api Key). Every report the game sends lands in that project, and the project shows how many reports it got, when the last one arrived and from which build.

| Credential | Header | Who holds it | What it can do |
|---|---|---|---|
| **Admin key** | `x-lumalens-admin-key` | You, in scripts. Lambda env var `LUMALENS_ADMIN_KEY` | Everything: manage projects, read, update and delete any bug |
| **Session** | `Authorization: Bearer lls_…` | A team member signed in to the dashboard | What the admin key can do, except creating bugs; expires after 12 hours |
| **Project key** | `x-lumalens-key` | Shipped inside game builds | **Write-only** for its own project: `POST /bugs`, `POST /uploads`, `PUT /bugs/{id}` (S3 keys only) |

- A project key looks like `llk_<projectId>.<secret>`. Only a hash of the secret is stored, so the full key is shown **once**, when the project is created or its key is rotated. The API shows the last 4 characters as `keyHint`.
- A project key can be extracted from a build. Whoever extracts it can only send reports to that one project: they can't read anything, and a bug of another project answers 404. Fix a leak with `POST /projects/{id}/key`; the old key stops working at once and other projects are unaffected.
- Any other route with a project key is **403 `forbidden`**. A missing or wrong key is 401. If both headers are sent, only the admin key is checked.

### Project

| Field | Type | Rules |
|---|---|---|
| `id` | string | UUID, set by the server |
| `name` | string | required, 1–60 chars (trimmed) |
| `engine` | enum | `unity`, `godot`, `unreal`, `web` (required, can't change later) |
| `description` | string | optional, max 500 chars |
| `keyHint` | string | last 4 chars of the current key |
| `reportCount` | number | reports received so far (not lowered when a bug is deleted) |
| `lastReportAt`, `lastBuildVersion` | string | set by every `POST /bugs`; absent until the first report |
| `createdAt`, `updatedAt` | string | ISO 8601, set by the server |

The key's hash is stored as `keyHash` and never returned by the API.

## Dashboard accounts

The dashboard is for people, so it signs in with an account instead of the admin key.

- **Register** (`POST /auth/register`) with name, email, password (8–128 characters) and the team's **invite code**, the Lambda env var `LUMALENS_INVITE_CODE`. Without the env var, sign-ups are closed (403 `registration_closed`); a wrong code is 403 `invalid_invite`. Only people the owner gives the code to can sign up.
- **Log in** (`POST /auth/login`) with email and password. A wrong password and an unknown email give the same 401 `invalid_credentials`, and both take the same time, so the API doesn't reveal which emails have accounts.
- Both return a **session token** (`lls_<payload>.<signature>`, HMAC-SHA256, valid 12 hours). The dashboard keeps it in `sessionStorage` and sends it as `Authorization: Bearer`. `GET /auth/me` returns the signed-in user.
- **Passwords** are stored only as a scrypt hash with a per-user salt, in `LumaLensUsers` (key: the lowercased email, so an email can have one account; a second sign-up is 409 `email_taken`).
- The signing key is derived from `LUMALENS_ADMIN_KEY`, so **rotating the admin key signs everyone out**. There is no other revocation: tokens are stateless.
- Every signed-in user is a team member with the same rights. Per-user roles and per-project access are [future work](docs/architecture.md#future-work).

## BugReport

| Field | Type | Rules |
|---|---|---|
| `id` | string | UUID, set by the server |
| `projectId` | string | UUID, set by the server from the project key |
| `title` | string | required, 1–120 chars |
| `description` | string | optional, max 2000 chars |
| `severity` | enum | `low`, `medium`, `high`, `crash` (required) |
| `status` | enum | `open`, `in_progress`, `fixed`, `wontfix`; default `open` |
| `source` | enum | `manual`, `auto`; default `manual` |
| `engine` | enum | `unity`, `godot`, `unreal`, `web` (required) |
| `runContext` | enum | `editor`, `build` (required) |
| `buildVersion` | string | required, max 32 chars |
| `platform` | enum | `windows`, `webgl`, `android`, `linux`, `mac` (required) |
| `scene` | string | optional, max 120 chars |
| `posX`, `posY`, `posZ` | number | optional |
| `coordSpace` | enum | `2d`, `3d`; optional |
| `envSnapshot` | object | optional, free-form |
| `logKey`, `screenshotKey` | string | optional S3 keys. On update: max 200 chars, must start with `logs/` / `screenshots/` |
| `createdAt`, `updatedAt` | string | ISO 8601, set by the server |

Create bodies are strict: unknown fields and client-sent `id`/`projectId`/`createdAt`/`updatedAt` are rejected. Updates accept only `status`, `severity`, `description`, `screenshotKey` and `logKey`, and need at least one of them. With a project key, only `screenshotKey` and `logKey`, and each must be exactly the key `POST /uploads` gave for that bug.

## Routes

A missing or wrong key is 401 on every route except the two sign-in routes. "Admin" routes are 403 with a project key, and also accept a dashboard session.

| Key | Method | Path | Success | Errors |
|---|---|---|---|---|
| Admin | `POST` | `/projects` | 201 `{ project, projectKey }` (the only time the full key is shown) | 400 |
| Admin | `GET` | `/projects` | 200 `{ items, count }`, most recent report first | — |
| Admin | `GET` | `/projects/{id}` | 200 project | 404 |
| Admin | `PUT` | `/projects/{id}` | 200 project (`name`, `description`) | 400, 404 |
| Admin | `DELETE` | `/projects/{id}` | 204 | 404, 409 `project_not_empty` while it still has bugs (no cascade) |
| Admin | `POST` | `/projects/{id}/key` | 201 `{ projectKey }`; the old key stops working at once | 404 |
| Admin | `GET` | `/projects/{id}/bugs` | 200 `{ items, count }`, newest first, max 500. Optional `?status=`, `?buildVersion=`, `?runContext=` | 400, 404 |
| Admin | `GET` | `/bugs/{id}` | 200 item | 404 |
| Admin | `DELETE` | `/bugs/{id}` | 204, empty body | 404 |
| Project | `POST` | `/bugs` | 201 item with the key's `projectId`; updates the project's `reportCount`, `lastReportAt`, `lastBuildVersion` | 400 `invalid_json` / `validation_failed`; 403 with the admin key (it names no project) |
| Both | `PUT` | `/bugs/{id}` | 200 updated item | 400, 404 (also for a bug of another project) |
| None | `POST` | `/auth/register` | 201 `{ user, token, expiresAt }` | 400, 403 `invalid_invite` / `registration_closed`, 409 `email_taken` |
| None | `POST` | `/auth/login` | 200 `{ user, token, expiresAt }` | 400, 401 `invalid_credentials` |
| Session | `GET` | `/auth/me` | 200 user | 401, 403 with a key |
| Both | `POST` | `/uploads` | 201 `{ uploadUrl, key, contentType, expiresIn }` | 400, 404 (unknown bug, or another project's), 500 if `BUCKET_NAME` is unset |
| Admin | `POST` | `/downloads` | 200 `{ downloadUrl, key, contentType, expiresIn }`: a presigned S3 GET (5 min) for the bug's `screenshot` or `log`; the S3 key comes from the bug, never from the request | 400, 404 (unknown bug, or no such file on it), 500 if `BUCKET_NAME` is unset |

There is no global `GET /bugs` any more: bugs are always listed per project.

Every response carries an `x-lumalens-instance` header: a short id made once per Lambda execution environment, at cold start (which also writes a `cold_start` line to CloudWatch). It shows whether two responses came from the same environment, which is how the [restart test](#7-verification-persistence-after-restart-and-failurerecovery) proves the data came from DynamoDB and not from memory.

### Uploading a screenshot or log

1. `POST /uploads` with `{ "bugId": "<id>", "kind": "screenshot" }` (or `"log"`). The bug must exist and, with a project key, belong to that project.
2. `PUT` the file to `uploadUrl` with exactly the returned `Content-Type` (`image/png` for `screenshots/<projectId>/<bugId>.png`, `text/plain` for `logs/<projectId>/<bugId>.txt`) and no LumaLens header. S3 answers 200. The URL expires after `expiresIn` seconds (300).
3. `PUT /bugs/{id}` with `{ "screenshotKey": "<key>" }` and/or `{ "logKey": "<key>" }`.

`POST /uploads` doesn't touch the report. Keeping each project's files under its own prefix lets a later cleanup delete one project's objects at once.

## Lambda environment variables

| Variable | Value | Notes |
|---|---|---|
| `TABLE_NAME` | `LumaLensReports` | required by every route |
| `PROJECTS_TABLE_NAME` | `LumaLensProjects` | required by project routes and every project-key request |
| `LUMALENS_ADMIN_KEY` | your generated admin key | required for admin routes (without it, nobody is admin). Set it in the console only. Replaces the old `LUMALENS_KEY`, which is no longer read |
| `BUCKET_NAME` | `lumalens-shots-542230` | required by `POST /uploads` (500 + a CloudWatch error if unset) |
| `USERS_TABLE_NAME` | `LumaLensUsers` | required by `/auth/register` and `/auth/login` |
| `LUMALENS_INVITE_CODE` | a code you choose and give to teammates | needed to register dashboard accounts (without it, sign-ups are closed). Set it in the console only |

Unknown routes return 404. Unexpected errors return 500 `{"error":"internal_error"}` and are logged to CloudWatch.

## Local setup

Requires Node.js 20 or newer. Run from PowerShell (or any shell):

```powershell
cd backend
npm ci
npm test            # vitest unit tests (DynamoDB is mocked, no AWS calls)
npm run typecheck   # tsc --noEmit, strict
npm run build       # -> backend/dist/index.js and backend/dist/function.zip
```

From the repo root:

```powershell
npm ci
npm run lint:openapi   # validate docs/openapi.yaml
npm run test:crud      # CRUD cycle against the deployed API (see Deploy, step 4)
npm run test:unity-e2e # Unity client editor + build reports against the deployed API (docs/lab-guide.md, step 6)
npm run test:cors      # CORS as a browser sees it, Function URL and S3 (docs/lab-guide.md, step 7)
npm run test:webgl     # WebGL loader snippet unit tests (node --test, offline)
npm run test:recovery  # persistence after a Lambda restart + failure/recovery (needs the AWS CLI, see Deploy, step 7)
npm run dashboard      # web dashboard at http://localhost:5173 (dashboard/README.md); run npm --prefix dashboard ci first
npm run deploy         # upload function.zip to lumalens-api (see Deploy, step 6)
```

Repo layout: `backend/` (Lambda source, tests, build script), `infra/` (CloudFormation templates for the table and the bucket), `docs/` (architecture, OpenAPI, design brief, lab guide), `scripts/` (deploy, CRUD, CORS, restart and failure/recovery, and Unity end-to-end tests), `unity-client/` (Unity package that sends reports, Week 13, see [its README](unity-client/README.md)) and `webgl-snippet/` (WebGL template that reports "game won't load" before Unity starts, Week 14, see [its README](webgl-snippet/README.md)) and `dashboard/` (web dashboard with a landing page, sign-up and log-in, projects, bugs, screenshots, logs and editor vs build comparison, see [its README](dashboard/README.md)).

## Deploy (AWS Academy Learner Lab)

Everything goes in **us-east-1**, in **AWS Academy Learner Lab** → Modules → Launch AWS Academy Learner Lab → **Start Lab**. The same steps also work in the Cloud Foundations sandbox, where Weeks 12–13 were deployed. Step-by-step with screenshots to take: [docs/lab-guide.md](docs/lab-guide.md).

- **Deploy, test and record in one session.** Lab credentials expire with the session, and in our runs the resources were gone by a later session (4 Dec 2026), so expect to redeploy. Still [clean up](#8-cleanup-end-of-the-session) yourself: what is left running uses the lab's credit.
- You can't create IAM roles: anything that needs a role uses the existing **LabRole**.
- Everything is serverless and on-demand (no NAT Gateway), so the budget only pays for actual requests.
- Run the AWS CLI from **CloudShell** in the console (it already has the lab credentials), or from your PC after copying **AWS Details → AWS CLI** into `~/.aws/credentials` (refresh it every session). The built-in terminal on the lab page has no usable CLI.

### 0. Before the session

```powershell
cd backend
npm ci
npm test
npm run build        # -> backend/dist/function.zip
cd ..
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"   # your LUMALENS_ADMIN_KEY
```

Keep the generated key out of the repo. Project keys are made by the API later (step 4).

### 1. DynamoDB tables (CloudFormation as LabRole)

The sandbox user can't call `dynamodb:CreateTable` (and IAM roles can't be created anywhere in AWS Academy), so create the tables with CloudFormation running as LabRole. In CloudShell:

```bash
git clone https://github.com/AkioAfif/LumaLens.git && cd LumaLens
R=$(aws iam get-role --role-name LabRole --query Role.Arn --output text)
aws cloudformation create-stack --stack-name lumalens-table \
  --template-body file://infra/dynamodb-table.yaml --role-arn $R
aws cloudformation wait stack-create-complete --stack-name lumalens-table
```

Result: `LumaLensReports` (partition key `id`, GSI `byProject`) and `LumaLensProjects` (partition key `id`), both on-demand. If the stack already exists in this session from before projects, run the same command with `update-stack` and wait with `stack-update-complete`.

### 2. Lambda function

Build in CloudShell (Node.js 20 is preinstalled), then create the function as LabRole:

```bash
cd backend && npm ci && npm test && npm run build
aws lambda create-function --function-name lumalens-api --runtime nodejs20.x \
  --architectures x86_64 --handler index.handler --role $R --timeout 10 \
  --environment 'Variables={TABLE_NAME=LumaLensReports,PROJECTS_TABLE_NAME=LumaLensProjects,USERS_TABLE_NAME=LumaLensUsers}' \
  --zip-file fileb://dist/function.zip
```

Then add the admin key yourself in the console, so it never appears in a terminal history: Lambda → `lumalens-api` → Configuration → **Environment variables** → Edit → add `LUMALENS_ADMIN_KEY` = the key from step 0 (keep `TABLE_NAME` and `PROJECTS_TABLE_NAME`).

### 3. Function URL

```bash
aws lambda add-permission --function-name lumalens-api --statement-id FunctionUrlPublic \
  --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE
aws lambda add-permission --function-name lumalens-api --statement-id FunctionUrlInvoke \
  --action lambda:InvokeFunction --principal '*' --invoked-via-function-url
aws lambda create-function-url-config --function-name lumalens-api --auth-type NONE
```

The last command prints the URL, `https://<url-id>.lambda-url.us-east-1.on.aws/`. Auth type `NONE` means AWS doesn't sign requests; the Lambda still rejects any request without a valid admin or project key.

### 4. Test the deployed API

```powershell
$env:LUMALENS_API_URL = "https://<url-id>.lambda-url.us-east-1.on.aws"   # no trailing /
$env:LUMALENS_ADMIN_KEY = "<admin key from step 0>"
npm run test:crud    # projects, bugs with a project key, 403/404/409 checks, key rotation, cleanup
node scripts/test-crud.mjs --keep   # same, but leaves the test projects and bug
```

The test creates two throwaway projects, sends a bug with project A's key, checks that the key is write-only (403) and that project B's key can't touch A's bug (404), checks the 409 on deleting a project with bugs and the 401 for a rotated key, then deletes everything it made. Each run saves a transcript with all keys masked (see the top of `scripts/test-crud.mjs`).

**Create a project for a game.** With the same two env vars set:

```powershell
$p = Invoke-RestMethod -Method Post -Uri "$env:LUMALENS_API_URL/projects" `
  -Headers @{ 'x-lumalens-admin-key' = $env:LUMALENS_ADMIN_KEY } -ContentType 'application/json' `
  -Body '{"name":"Moon Rover","engine":"unity"}'
$p.project.id   # for GET /projects/<id>/bugs
$p.projectKey   # shown once: paste it into the game's LumaLensConfig → Api Key
```

Lost the key? `POST /projects/<id>/key` makes a new one (the old one stops working).

### 5. S3 bucket and uploads (Week 13)

> **Verified in the sandbox on 26 Nov 2026:** LabRole can create the bucket through CloudFormation, and S3 accepts PUTs to URLs presigned with LabRole's credentials (`--uploads` test: all steps passed). If a later session behaves differently, [docs/lab-guide.md, Step 5](docs/lab-guide.md#step-5--s3-bucket-and-uploads-week-13-10-min) has a console fallback.

In CloudShell, in the cloned repo (with `$R` from step 1):

```bash
git pull
aws cloudformation create-stack --stack-name lumalens-bucket   --template-body file://infra/s3-bucket.yaml --role-arn $R
aws cloudformation wait stack-create-complete --stack-name lumalens-bucket
aws cloudformation describe-stacks --stack-name lumalens-bucket   --query 'Stacks[0].Outputs' --output table
```

Then deploy the new code (step 6) and add `BUCKET_NAME` = `lumalens-shots-542230` **in the console**: Lambda → `lumalens-api` → Configuration → Environment variables → Edit → Add environment variable. Keep `TABLE_NAME`, `PROJECTS_TABLE_NAME` and `LUMALENS_ADMIN_KEY`.

> ⚠️ Don't use `aws lambda update-function-configuration --environment` for this. It **replaces all** environment variables, so unless you pass the others again it deletes them, and passing the admin key puts it in your shell history. For reference only, the safe CLI form is:
>
> ```bash
> aws lambda update-function-configuration --function-name lumalens-api \
>   --environment 'Variables={TABLE_NAME=LumaLensReports,PROJECTS_TABLE_NAME=LumaLensProjects,LUMALENS_ADMIN_KEY=<your admin key>,BUCKET_NAME=lumalens-shots-542230}'
> ```

Test the uploads from your PC (same env vars as step 4):

```powershell
node scripts/test-crud.mjs --uploads
```

It runs the normal cycle, then creates a second bug with project A's key, presigns a screenshot and a log upload (keys under `screenshots/<projectId>/` and `logs/<projectId>/`), PUTs a 1×1 PNG and a short text file to S3 (expects 200), stores both keys with `PUT /bugs/{id}`, and checks them with `GET`. The keys and the presigned query strings are masked in the transcript. The second bug, both objects and project A stay in place for the screenshots.

### 6. Redeploying code changes

From CloudShell, in the cloned repo:

```bash
git pull && cd backend && npm ci && npm run build
aws lambda update-function-code --function-name lumalens-api --zip-file fileb://dist/function.zip
```

Or locally with `npm run deploy`, after putting the session's AWS CLI credentials in `~/.aws/credentials`.

**Moving a running session from the single key to projects.** Usually not needed, since a new session starts empty. If the session already runs the pre-projects version:

1. `git pull`, then step 1 with `update-stack` (adds `LumaLensProjects` and the `byProject` index; wait for `stack-update-complete`).
2. Redeploy the code as above.
3. In the console's environment variables: remove `LUMALENS_KEY`, add `LUMALENS_ADMIN_KEY` and `PROJECTS_TABLE_NAME` = `LumaLensProjects`. Until then, every request is 401 (or 500 for project routes).
4. Create a project (step 4) and put its key in the game. Reports sent before have no `projectId`, so they don't appear in any project's list; read or delete them by id, or let the session end.

### 7. Verification: persistence after restart, and failure/recovery

Run from **CloudShell** in the cloned repo (it already has the AWS CLI and the lab credentials), after `git pull` and a redeploy (step 6). Type the admin key instead of pasting it into a command, so it stays out of the shell history:

```bash
read -rs LUMALENS_ADMIN_KEY && export LUMALENS_ADMIN_KEY
export LUMALENS_API_URL=https://<url-id>.lambda-url.us-east-1.on.aws
node scripts/test-recovery.mjs      # saves docs/evidence/recovery-test.txt
```

(From a PC: `npm run test:recovery`, with the session's credentials in `~/.aws/credentials` and the two env vars set as in step 4.)

| Part | What happens | Expected |
|---|---|---|
| **Persistence** | Create a project and a bug, change the bug, read both back. Then **restart the Lambda** (change its description: Lambda retires every running execution environment) and read them again | The bug and the project are unchanged, and the response comes from a **new** `x-lumalens-instance` (a cold start), so the data came from DynamoDB |
| **Failure** | Remove `BUCKET_NAME` from the Lambda's environment, as a bad configuration change would | `POST /uploads` is `500 internal_error`, reading the bug is still 200, and CloudWatch Logs has `BUCKET_NAME env var is not set` |
| **Recovery** | Put the original environment back | `POST /uploads` is 201 again and the bug is intact |

The script always restores the environment and description, also when a step fails or on Ctrl+C, and deletes its project and bug (`--keep` leaves them). The transcript lists environment variables by name only and masks every key and presigned URL. Expected: `RESULT: all checks passed`.

Other evidence for the same requirements:

| Requirement | Evidence |
|---|---|
| API tests | `npm run test:crud` (CRUD on projects and bugs, 401/403/404/409, key rotation), `--uploads`, `npm run test:cors`, `npm run test:unity-e2e`; 157 backend + 47 dashboard unit tests (`npm test` in `backend/` and `dashboard/`) |
| Security | Admin key only in the Lambda's environment; project keys are write-only, stored as a hash and rotatable (`test:crud` steps 9–14, 18–19); S3 Block Public Access and SSE-S3; no secrets in Git (`.gitignore` covers `.env*` and `docs/evidence/`) |
| Monitoring | CloudWatch Logs `/aws/lambda/lumalens-api`: `cold_start` lines, request errors, the `F5` error above |

### 8. Cleanup (end of the session)

Clean up yourself before submitting, so nothing keeps running or using the lab's credit. In CloudShell:

```bash
aws lambda delete-function-url-config --function-name lumalens-api
aws lambda delete-function --function-name lumalens-api
aws s3 rm s3://lumalens-shots-542230 --recursive          # a stack can't delete a bucket that still holds objects
aws cloudformation delete-stack --stack-name lumalens-bucket
aws cloudformation delete-stack --stack-name lumalens-table  # deletes both tables and all reports
aws cloudformation wait stack-delete-complete --stack-name lumalens-bucket
aws cloudformation wait stack-delete-complete --stack-name lumalens-table
aws logs delete-log-group --log-group-name /aws/lambda/lumalens-api
```

Then check that nothing is left: `aws lambda list-functions --query 'Functions[].FunctionName'`, `aws dynamodb list-tables`, `aws s3 ls | grep lumalens`, `aws cloudformation list-stacks --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE`. Locally, close the dashboard (`Ctrl+C`), remove `LUMALENS_ADMIN_KEY` from the shell (`Remove-Item Env:LUMALENS_ADMIN_KEY` / `unset LUMALENS_ADMIN_KEY`) and any credentials from `~/.aws/credentials`, and check `git status` shows no `.env` or evidence file staged. The admin key is useless once the function is gone.

### Intended: API Gateway HTTP API

Where API Gateway is allowed (for example a full Learner Lab), put an HTTP API in front of the same Lambda instead of the Function URL:

- API Gateway → **Create API** → HTTP API → Build. Integration: Lambda `lumalens-api` (payload format 2.0). API name `lumalens-http`.
- Routes, all to that integration: `ANY /projects`, `ANY /projects/{proxy+}`, `POST /bugs`, `ANY /bugs/{id}`, `POST /uploads`, `POST /downloads` (the Lambda answers 404 or 403 for the methods it doesn't serve). Stage `$default`, auto-deploy on.
- Protect → **Throttling** → `$default` stage: rate **10**, burst **20**.

The handler needs no changes; point `LUMALENS_API_URL` at the HTTP API's invoke URL.
