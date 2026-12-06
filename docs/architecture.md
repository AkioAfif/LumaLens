# LumaLens architecture

![LumaLens architecture](architecture.png)

The PNG is generated with [AWS Diagram-as-Code](https://github.com/awslabs/diagram-as-code) from [`architecture.dac.yaml`](architecture.dac.yaml). Edit the YAML and run `awsdac architecture.dac.yaml -o architecture.png` (from `docs/`) to regenerate it.

```mermaid
flowchart LR
    subgraph Clients
        ADMIN["Developer: curl / scripts<br/>(admin key)"]
        UNITY["Unity client<br/>editor + builds"]
        WEBGL["WebGL loader snippet<br/>(in the page, before Unity)"]
        DASH["Web dashboard<br/>(browser, signed-in account)"]
    end

    subgraph AWS["AWS us-east-1"]
        URL["Lambda Function URL<br/>(payload v2.0, auth NONE, CORS)"]
        LAMBDA["Lambda<br/>lumalens-api<br/>(Node.js 20, LabRole)"]
        REPORTS[("DynamoDB<br/>LumaLensReports<br/>+ GSI byProject")]
        PROJECTS[("DynamoDB<br/>LumaLensProjects")]
        USERS[("DynamoDB<br/>LumaLensUsers")]
        CFN["CloudFormation<br/>lumalens-table, lumalens-bucket"]
        CW["CloudWatch Logs"]
        S3[("S3<br/>lumalens-shots-542230<br/>(private, SSE-S3)")]
    end

    ADMIN -->|HTTPS + x-lumalens-admin-key| URL
    UNITY -->|HTTPS + x-lumalens-key| URL
    WEBGL -->|HTTPS + x-lumalens-key| URL
    DASH -->|HTTPS + Authorization: Bearer session| URL
    URL -->|invoke| LAMBDA
    CFN -->|creates, as LabRole| REPORTS
    CFN -->|creates, as LabRole| PROJECTS
    CFN -->|creates, as LabRole| USERS
    CFN -->|creates, as LabRole| S3
    LAMBDA -->|Put/Get/Query/Update/DeleteItem| REPORTS
    LAMBDA -->|Put/Get/Scan/Update/DeleteItem| PROJECTS
    LAMBDA -->|Put/GetItem: register, log in| USERS
    LAMBDA -->|console.log / console.error| CW
    LAMBDA -->|presign PutObject URL (POST /uploads)<br/>presign GetObject URL (POST /downloads)| S3
    UNITY -->|PUT screenshot / log<br/>to presigned URL| S3
    DASH -->|GET screenshot / log<br/>from presigned URL| S3
```

Every line exists today. Week 12 delivered the API, Week 13 the S3 uploads, projects and the Unity client, and Week 14 CORS, the WebGL loader snippet and the web dashboard (with `POST /downloads` for reading files). The presign steps are local signing operations in the Lambda, not calls to S3.

## Deployed vs intended front door

The intended front door is an **API Gateway HTTP API**: payload format 2.0, the 16 routes below (or one `$default` proxy route), stage throttling of 10 req/s with a burst of 20. AWS Academy denies `apigateway:POST`, for the lab user and for LabRole alike, both in the Cloud Foundations sandbox (Weeks 12–13) and in the Learner Lab where the final version runs (checked 4 Dec 2026), so the deployed system uses a **Lambda Function URL** instead.

Both deliver the same payload format 2.0 event, and the handler routes on `rawPath` and `requestContext.http.method` (named stages are stripped), so the code is identical behind either. See [Future work](#future-work) for what the switch would add.

The sandbox user also can't call `dynamodb:CreateTable`. CloudFormation running as LabRole can, so both tables come from [`infra/dynamodb-table.yaml`](../infra/dynamodb-table.yaml), deployed as stack `lumalens-table`. The bucket comes from [`infra/s3-bucket.yaml`](../infra/s3-bucket.yaml), deployed the same way as stack `lumalens-bucket`. Both were verified in the sandbox on 26 Nov and again on 1 Dec 2026.

## Credentials and routes

There are two kinds of key (design: [`design-projects.md`](design-projects.md)):

| Key | Header | Held by | Can do |
|---|---|---|---|
| **Admin key** | `x-lumalens-admin-key` | The developer. Lambda env var `LUMALENS_ADMIN_KEY` | Everything |
| **Project key** `llk_<projectId>.<secret>` | `x-lumalens-key` | Shipped in game builds and the WebGL page | **Write-only** for its own project |
| **Session** `lls_<payload>.<sig>` | `Authorization: Bearer` | A team member signed in to the dashboard | Same as the admin key, except creating bugs. 12 hours |

A project key is checked by loading its project and comparing `sha256(secret)` with the stored `keyHash` in constant time. Only the hash is stored, and the full key is shown once. Rotating a key (`POST /projects/{id}/key`) stops the old one at once.

| Route | Admin key | Project key |
|---|---|---|
| `POST /projects`, `GET /projects` | ✓ | 403 |
| `GET/PUT/DELETE /projects/{id}`, `POST /projects/{id}/key`, `GET /projects/{id}/bugs` | ✓ | 403 |
| `POST /bugs` | 403 (bugs belong to a project) | ✓, `projectId` taken from the key |
| `POST /uploads` | ✓ | ✓, own project's bugs only (else 404) |
| `PUT /bugs/{id}` | ✓ (status, severity, description, keys) | ✓, only `screenshotKey` / `logKey`, own project only |
| `GET/DELETE /bugs/{id}` | ✓ | 403 |
| `POST /downloads` | ✓ (presigned GET for a bug's screenshot or log) | 403 |
| `POST /auth/register`, `POST /auth/login` | no key needed (register needs the invite code) | no key needed |
| `GET /auth/me` | 403 (session only) | 403 |

**Dashboard accounts.** A person registers with the team's invite code (`LUMALENS_INVITE_CODE`) and logs in with email and password. The password is stored only as a scrypt hash (per-user salt) in `LumaLensUsers`, keyed by the lowercased email. Login answers the same 401 for an unknown email and a wrong password, and runs scrypt in both cases. The session token is stateless: HMAC-SHA256 over `{ sub, email, name, exp }`, with a key derived from `LUMALENS_ADMIN_KEY`, valid 12 hours. Rotating the admin key therefore signs every session out. The rows on the right of this table say what a session may do: the same as the admin key, except `POST /bugs` and `GET /auth/me`.

## Request / data flow

1. A client sends an HTTPS request to the Function URL with one of the two key headers. A browser first sends a CORS preflight `OPTIONS` request, which the Function URL answers itself (see [Network](#network)).
2. The Function URL invokes the `lumalens-api` Lambda with a payload format 2.0 event (the same shape an HTTP API proxy integration sends).
3. The Lambda resolves the caller:
   - With the admin header, a constant-time compare against `LUMALENS_ADMIN_KEY`.
   - Otherwise, the project key, looked up in `LumaLensProjects`.
   - Otherwise, `Authorization: Bearer <session>`, checked by its signature and expiry (no database read).

   A missing or wrong key is 401. A project key on a route outside its list is 403.
4. The Lambda routes on method and path, validates the body with zod (strict: unknown keys are rejected), and calls DynamoDB through `DynamoDBDocumentClient`. Table names come from `TABLE_NAME` and `PROJECTS_TABLE_NAME`.
   - `POST /bugs` stores the report with the key's `projectId`, then updates the project's `reportCount`, `lastReportAt` and `lastBuildVersion`.
   - `GET /projects/{id}/bugs` is a `Query` on the `byProject` index, newest first, capped at 500.
5. The response goes back through the Function URL as JSON. Unexpected errors are written to CloudWatch Logs with `console.error`, and the client only gets `{"error":"internal_error"}`.
6. Uploads:
   - `POST /uploads` `{ bugId, kind }` checks that the bug exists and belongs to the caller's project. It then presigns a PutObject URL, valid for 300 s with `Content-Type` signed, for either `screenshots/<projectId>/<bugId>.png` (`image/png`) or `logs/<projectId>/<bugId>.txt` (`text/plain`). The bucket comes from `BUCKET_NAME`.
   - The client PUTs the file straight to S3; the bytes never pass through the Lambda.
   - The client then stores the key on the report with `PUT /bugs/{id}`. A project key may only store the exact key `POST /uploads` returned for that bug. Only the object keys are stored in DynamoDB.
7. Downloads (dashboard): `POST /downloads` `{ bugId, kind }` (admin only) reads the S3 key stored on the bug and presigns a GetObject URL, valid for 300 s. The browser loads the screenshot or log straight from S3. The key always comes from the bug item, never from the request, so the route can't be used to read other objects.
8. Every response carries `x-lumalens-instance`, an id made once per execution environment, and each cold start logs a `cold_start` line to CloudWatch. The [restart test](../README.md#7-verification-persistence-after-restart-and-failurerecovery) uses it to show that data read after a restart came from DynamoDB.

### Clients

- **Unity client** ([`unity-client/`](../unity-client/README.md)):
  - Sends manual reports and auto-captured errors and exceptions, each with an environment snapshot, from the Editor (`runContext: editor`) and from builds (`runContext: build`).
  - Manual reports and exceptions also get a screenshot and the last 100 KB of `Player.log` through the upload flow above.
- **WebGL loader snippet** ([`webgl-snippet/`](../webgl-snippet/README.md)):
  - Runs in the web page before Unity starts, and reports "the game won't load" failures with `fetch()`: wrong `Content-Encoding`, missing build files, `createUnityInstance` rejecting.
  - Each broken build sends one report.
- **Web dashboard** ([`dashboard/`](../dashboard/README.md)):
  - A React (Vite) app in the browser: a landing page, sign-up and log-in, then projects, each project's bugs with filters, a bug's details with its screenshot and log (through `POST /downloads`), status changes, and an editor vs build `envSnapshot` comparison.

## S3 bucket

`lumalens-shots-542230` ([`infra/s3-bucket.yaml`](../infra/s3-bucket.yaml)):

- **Private:** Block Public Access on (all four settings), ACLs disabled (bucket owner enforced). The only way in from outside is a presigned URL.
- **Encryption:** default SSE-S3 (AES256).
- **Layout:** `screenshots/<projectId>/<bugId>.png` and `logs/<projectId>/<bugId>.txt`, so one project's files share a prefix.
- **Lifecycle:** objects under `logs/` expire after 30 days; incomplete multipart uploads are aborted after 1 day. Screenshots are kept (see [Future work](#future-work)).
- **CORS:** `PUT` with `Content-Type` and `GET` from any origin, so a browser (WebGL) build can upload and the dashboard can read a log. For a release, narrow `AllowedOrigins` to the origin the game is served from (the same list as the Function URL's CORS, see Network). Native builds don't need CORS.
- Presigned URLs are signed with the Lambda's LabRole session credentials, so a URL also stops working when that session expires, even within its 300 s.

## IAM

**Actual:** AWS Academy labs can't create IAM roles, so the Lambda runs as the existing **LabRole**. LabRole is much broader than the function needs. The Function URL is public at the AWS level (auth type `NONE`, resource policy allowing `lambda:InvokeFunctionUrl` and `lambda:InvokeFunction` via the URL); the key check in the Lambda is what keeps strangers out.

**Intended least privilege**, which is what we would attach in a normal account:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "dynamodb:PutItem",
        "dynamodb:GetItem",
        "dynamodb:Query",
        "dynamodb:UpdateItem",
        "dynamodb:DeleteItem"
      ],
      "Resource": [
        "arn:aws:dynamodb:us-east-1:<account-id>:table/LumaLensReports",
        "arn:aws:dynamodb:us-east-1:<account-id>:table/LumaLensReports/index/byProject"
      ]
    },
    {
      "Effect": "Allow",
      "Action": [
        "dynamodb:PutItem",
        "dynamodb:GetItem",
        "dynamodb:Scan",
        "dynamodb:UpdateItem",
        "dynamodb:DeleteItem"
      ],
      "Resource": "arn:aws:dynamodb:us-east-1:<account-id>:table/LumaLensProjects"
    },
    {
      "Effect": "Allow",
      "Action": ["dynamodb:PutItem", "dynamodb:GetItem"],
      "Resource": "arn:aws:dynamodb:us-east-1:<account-id>:table/LumaLensUsers"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject"],
      "Resource": [
        "arn:aws:s3:::lumalens-shots-542230/screenshots/*",
        "arn:aws:s3:::lumalens-shots-542230/logs/*"
      ]
    }
  ]
}
```

It would also need the standard CloudWatch Logs write permissions (`AWSLambdaBasicExecutionRole`). There is no `Scan` on the reports table: reports are only listed per project, through the index.

## Network

- **No custom VPC, on purpose.** The Lambda runs in the AWS-managed network. Putting it in a VPC would mean paying for a NAT Gateway (or adding VPC endpoints) to reach DynamoDB and S3, and this project gains nothing from that.
- **TLS** terminates at the Function URL endpoint. Clients only ever talk HTTPS.
- **Throttling:** a Function URL has no stage throttling. In the lab the limits are the keys, the 10 s Lambda timeout and the account's concurrency limit. With API Gateway (intended), the `$default` stage is throttled to 10 requests/s with a burst of 20.
- **CORS:** configured on the Function URL itself (`--cors`, lab guide Step 3).
  - Settings: origins `*` for the course, methods `GET/POST/PUT/DELETE`, headers `content-type`, `x-lumalens-key` and `x-lumalens-admin-key`.
  - The Function URL answers the browser's preflight `OPTIONS` without invoking the Lambda, so the key check never sees it. The Lambda adds no CORS headers of its own, because adding them twice would break CORS.
  - Browsers use it from a WebGL build (the in-game client), the loader snippet in `webgl-snippet/`, and the dashboard. The S3 bucket has its own CORS rule for the presigned `PUT` and `GET` (see above).
  - `npm run test:cors` checks both. With API Gateway (intended), the same settings go on the HTTP API's built-in CORS.

## Future work

What the deployed system leaves out, and what we would do next. The **priority order** is at the end.

### 1. API Gateway HTTP API as the front door

**Why it's not deployed:** AWS Academy (sandbox and Learner Lab) denies `apigateway:POST` for the lab user and for LabRole (lab guide, "What the lab allows"). The Function URL is the stand-in.

**What it would add** over the Function URL:
- **Stage throttling**, 10 req/s with a burst of 20, plus **per-route** limits, for example a stricter limit on `POST /bugs`, which is the route game builds call.
- **AWS WAF** in front: rate-based rules per IP, managed rule groups, and IP blocking when a project key is abused.
- **A custom domain** (`api.lumalens.example`) with an ACM certificate, so a new deployment doesn't change the URL compiled into games.
- **Access logs** per request (route, status, latency), separate from the Lambda's own logs.
- **A place for authorizers:** a Lambda authorizer or a JWT authorizer (see 2), checked before the Lambda runs and cached.

**Migration cost: low, with no code change.**
1. Create an HTTP API with a Lambda proxy integration (payload format 2.0) and either the 16 routes or one `$default` route.
2. Move the CORS settings from the Function URL to the API's CORS config.
3. Set the stage throttling.
4. Point clients at the new URL (`LumaLensConfig.apiUrl`, the WebGL template variable, and the scripts' `LUMALENS_API_URL`), then delete the Function URL.

The handler already handles named stages (`routePath()` strips `/<stage>`) and both event sources send the same payload. Keeping one `$default` route keeps the routing in code, where it is unit-tested.

### 2. Authentication

**Today:**
- Per-project, write-only keys, stored as a hash and rotatable (`POST /projects/{id}/key`).
- One admin key, for the developer.

A key pulled out of a build can't read reports or touch other projects.

**The weakness that remains:** the same extracted key **can flood its project** with fake reports. The only limit today is the client's own throttle (`maxReportsPerMinute`), which an attacker doesn't run.

Next steps, from cheap to strong:

1. **Server-side rate limit per project.** A counter item per project and minute in DynamoDB, updated with a conditional `ADD` that fails above the limit, and the route returns `429 Too Many Requests`. This closes the flooding gap and needs nothing the sandbox blocks. With API Gateway, WAF rate rules add a per-IP limit on top.
2. **Separate projects for development and public builds.** This already works today; it's a convention to adopt. A key leaked from a public build is rotated without touching the team's own reporting.
3. **Short-lived client tokens.** The game exchanges its project key once for a token that is valid for minutes and scoped to report and upload. A Lambda authorizer checks it. A leaked token expires by itself; the project key is still in the build, but it can be rotated without everyone's sessions breaking at once.
4. **Per-user login for the dashboard and admin API** (Amazon Cognito user pool + API Gateway JWT authorizer). This replaces the single shared admin key with real users, roles per project, and an audit trail. Cognito is blocked in the sandbox, so this stays future work for the course.

### 3. Other gaps

| Gap | Today | Next step |
|---|---|---|
| **Pagination** | `GET /projects/{id}/bugs` returns at most 500 reports, with no way to get the rest (`GET /projects` lists all projects) | Return `nextToken` (from `LastEvaluatedKey`) and accept it back; let the client pick `limit` |
| **Files left behind** | `DELETE /bugs/{id}` deletes the item but **not** its screenshot and log in S3 | Delete both objects in the same request (`s3:DeleteObject` on the two prefixes), or clean up from a DynamoDB Stream |
| **Data retention** | Logs expire after 30 days, but **screenshots and report items are kept forever** | A DynamoDB TTL attribute (`expiresAt`, for example 90 days, per project), and a lifecycle rule on `screenshots/` matching it |
| **Dashboard accounts** | Email + password accounts with an invite code (done). Every account has the same rights; sessions can't be revoked one by one; there is no login rate limit and no password reset | Roles and per-project access; a session table for revocation; a failed-login counter per email (like the per-project rate limit); or Cognito (Authentication, step 4) |
| **Offline retry** | A report or upload that fails (no network, API down) is dropped | A small queue on disk in the Unity client (`Application.persistentDataPath`), retried at the next start, with an age limit |
| **WebGL builds** | No log tail on WebGL (no log file in the browser). On Direct3D 12, screenshots are rendered from the cameras and miss Screen Space - Overlay UI | Capture the browser console as the "log" on WebGL; revisit Unity's screen capture on Direct3D 12 in later Unity versions |
| **CORS origin** | `*` for the course | Narrow the Function URL and the bucket to the real itch.io CDN origin (the procedure is in lab guide Step 3; `npm run test:cors -- --blocked-origin` checks it) |
| **Bug stats** | The report and its project's `reportCount` are two writes, not a transaction; a failed counter update is only logged | `TransactWriteItems` if the counts ever matter for billing or limits |
| **Other engines** | Unity only | Godot and Unreal clients. The API is already engine-agnostic (`engine` field, `envSnapshot` is free-form), so they only need a client |

### Priority

In order of value per effort:
1. Server-side rate limit per project.
2. Delete a bug's S3 files with the bug.
3. Pagination.
4. Retention (TTL + screenshot lifecycle).
5. ~~The dashboard with presigned GET.~~ Done: `dashboard/` and `POST /downloads`.
6. API Gateway + WAF, as soon as the account allows it.
7. Per-user login.

Items 1–4 are small backend changes that work in the lab today.
