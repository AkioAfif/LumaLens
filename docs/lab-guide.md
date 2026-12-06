# LumaLens — AWS Academy deploy guide (steps 0–10)

Step-by-step walkthrough for deploying LumaLens in **AWS Academy Learner Lab** (final version, Week 14) and testing it. Weeks 12–13 used the Cloud Foundations sandbox; the steps are the same. Everything goes in **us-east-1**. The evidence in `docs/evidence/` from 26 Nov 2026 was produced with the earlier single-key version (`LUMALENS_KEY`); this guide now describes the version with **projects**: an admin key for you, and a project key per game (see [README → Projects and keys](../README.md#projects-and-keys)).

Screenshots marked **📸** go in `docs/evidence/`. Each one should show the region (top-right of the console).

> **What the lab allows.** Tested in the sandbox on 26 Nov 2026 and in Learner Lab on 4 Dec 2026:
> - Lambda (as LabRole), Lambda Function URLs, S3, CloudWatch and CloudFormation work. Creating the bucket **via CloudFormation as LabRole** and **presigned PUTs signed by LabRole** both work (verified 26 Nov 2026, see Step 5).
> - **API Gateway is denied**, even for LabRole, in both (Learner Lab: `apigatewayv2:CreateApi` → `AccessDeniedException`). That's why the API is exposed through a Function URL.
> - **`dynamodb:CreateTable` is denied** for the sandbox user. CloudFormation running as LabRole can create the table.
> - IAM roles can't be created. Use the existing **LabRole**.

> ⚠️ **Do everything in one session:** deploy, test, take every screenshot and record the video. The sandbox deletes every resource when its session ends; in Learner Lab our resources were also gone by a later session. Then clean up (Step 10).

---

## Step 0 — Before the session (your PC, ~5 min)

**0.1 Build and test locally**

```powershell
cd D:\Orca\LumaLens
npm --prefix backend ci
npm --prefix backend test
```

**0.2 Generate your admin key**

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

Copy the output into a private note, **not** the repo. This is your `LUMALENS_ADMIN_KEY`. It never goes into a game build: games get a project key from the API in Step 4.

**0.3 Make the evidence folder**

```powershell
mkdir docs\evidence
```

**0.4 Start the lab**

1. AWS Academy → **AWS Academy Learner Lab** → **Modules** → **Launch AWS Academy Learner Lab**. (Sandbox: AWS Academy Cloud Foundations → Modules → Sandbox → Sandbox Lingkungan Hidup.)
2. Click **Start Lab**. Wait until the spinner on Start Lab stops (it can take ~10 minutes).
3. 📸 The lab page with the session timer (green dot next to AWS).
   To run the scripts from your PC instead of CloudShell: **AWS Details → AWS CLI → Show**, and paste it into `~/.aws/credentials` (Windows: `%USERPROFILE%\.aws\credentials`). Never commit or screenshot it.
4. Click **AWS** to open the console. If the browser says "You must first log out before logging into a different AWS account", log out of the other AWS account first, then click **AWS** again.
5. Top-right: check the region is **N. Virginia (us-east-1)**.

**0.5 Open CloudShell**

Click the **CloudShell** icon (bottom-left of the console). It already has the lab credentials. The terminal on the AWS Academy page does **not**, and its AWS CLI is too old.

📸 Run this and screenshot it:

```bash
aws sts get-caller-identity
aws configure get region; echo $AWS_REGION
```

---

## Step 1 — DynamoDB tables via CloudFormation (~3 min)

In CloudShell:

```bash
cd ~ && git clone https://github.com/AkioAfif/LumaLens.git && cd LumaLens
R=$(aws iam get-role --role-name LabRole --query Role.Arn --output text)
aws cloudformation create-stack --stack-name lumalens-table \
  --template-body file://infra/dynamodb-table.yaml --role-arn $R
aws cloudformation wait stack-create-complete --stack-name lumalens-table
for t in LumaLensReports LumaLensProjects LumaLensUsers; do
  aws dynamodb describe-table --table-name $t \
    --query 'Table.[TableName,TableStatus,BillingModeSummary.BillingMode]' --output text
done
aws dynamodb describe-table --table-name LumaLensReports \
  --query 'Table.GlobalSecondaryIndexes[].[IndexName,IndexStatus]' --output text
```

Expected: `LumaLensReports`, `LumaLensProjects` and `LumaLensUsers` `ACTIVE PAY_PER_REQUEST`, and `byProject ACTIVE`.

If the stack already exists in this session (deployed before projects), use `update-stack` with the same arguments and `wait stack-update-complete`.

- 📸 DynamoDB → Tables → `LumaLensReports` → **Overview**: partition key `id (String)`, capacity mode **On-demand**.
- 📸 Same table → **Indexes**: `byProject`, partition key `projectId`, sort key `createdAt`.
- 📸 DynamoDB → Tables → `LumaLensProjects` → **Overview**.
- 📸 CloudFormation → Stacks → `lumalens-table`: **CREATE_COMPLETE** (or UPDATE_COMPLETE).

---

## Step 2 — Lambda function (~3 min)

Still in CloudShell, in `~/LumaLens`:

```bash
cd backend && npm ci && npm test && npm run build
aws lambda create-function --function-name lumalens-api --runtime nodejs20.x \
  --architectures x86_64 --handler index.handler --role $R --timeout 10 \
  --environment 'Variables={TABLE_NAME=LumaLensReports,PROJECTS_TABLE_NAME=LumaLensProjects,USERS_TABLE_NAME=LumaLensUsers}' \
  --zip-file fileb://dist/function.zip
aws lambda wait function-active --function-name lumalens-api
```

**Add your admin key in the console** so it never lands in a terminal history:

1. Lambda → `lumalens-api` → **Configuration** → **Environment variables** → **Edit**.
2. **Add environment variable**: Key `LUMALENS_ADMIN_KEY`, Value = your key from 0.2. Keep `TABLE_NAME`, `PROJECTS_TABLE_NAME` and `USERS_TABLE_NAME`.
   Also add `LUMALENS_INVITE_CODE` = a code you make up (for example `node -e "console.log(require('crypto').randomBytes(9).toString('base64url'))"`). People need it to create a dashboard account (Step 8).
3. If an old `LUMALENS_KEY` is there, remove it: the code no longer reads it.
4. **Save**.

Don't screenshot the Environment variables page: it shows the key.

---

## Step 3 — Function URL (~1 min)

```bash
aws lambda add-permission --function-name lumalens-api --statement-id FunctionUrlPublic \
  --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE
aws lambda add-permission --function-name lumalens-api --statement-id FunctionUrlInvoke \
  --action lambda:InvokeFunction --principal '*' --invoked-via-function-url
aws lambda create-function-url-config --function-name lumalens-api --auth-type NONE \
  --cors '{"AllowOrigins":["*"],"AllowMethods":["GET","POST","PUT","DELETE"],"AllowHeaders":["content-type","authorization","x-lumalens-key","x-lumalens-admin-key"],"MaxAge":3600}' \
  --query FunctionUrl --output text
```

The last line prints the URL, for example `https://abc123.lambda-url.us-east-1.on.aws/`. Save it.

**CORS** (`--cors`) lets a browser call the API: a WebGL build, the loader snippet in `webgl-snippet/`, and later the dashboard. A browser first sends a preflight `OPTIONS` request without any key; with this setting the Function URL answers it itself, without running the Lambda (which would reply 401). The Lambda code adds no CORS headers of its own, and must not: the same header twice makes the browser reject the response. The Windows build doesn't need CORS.

If the URL already exists without CORS (created before this step had `--cors`), add it:

```bash
aws lambda update-function-url-config --function-name lumalens-api \
  --cors '{"AllowOrigins":["*"],"AllowMethods":["GET","POST","PUT","DELETE"],"AllowHeaders":["content-type","authorization","x-lumalens-key","x-lumalens-admin-key"],"MaxAge":3600}'
```

`"*"` allows any website to call the API. That's fine for the course: every call still needs a key, and a project key can only write to its own project. For a real release, put the exact origin the game is served from instead. On itch.io that's the HTML5 CDN domain, not `itch.io`: open the game page, DevTools → Network, and copy the `Origin` header of the request to the Function URL. Use the same list for the bucket's `AllowedOrigins` (`infra/s3-bucket.yaml`), then check with `npm run test:cors -- --blocked-origin https://example.com` (Step 7).

Screenshots:

- 📸 Lambda → `lumalens-api` → function **Overview** (shows the Function URL).
- 📸 **Configuration → Permissions**: execution role **LabRole**.
- 📸 Same page, scrolled to **Resource-based policy statements** (`FunctionUrlPublic` and `FunctionUrlInvoke`).
- 📸 **Configuration → Function URL**: the URL, Auth type **NONE**, and the **CORS** settings (allow origin, methods, headers).

---

## Step 4 — Test the deployed API (your PC, ~5 min)

**4.1 Set the URL and admin key** in the PowerShell window you'll run the test from:

```powershell
cd D:\Orca\LumaLens
$env:LUMALENS_API_URL = "https://abc123.lambda-url.us-east-1.on.aws"   # your URL, no trailing /
$env:LUMALENS_ADMIN_KEY = "<your admin key>"
```

**4.2 Run the full CRUD test**

```powershell
npm run test:crud
```

Expected (24 steps), then `RESULT: all steps passed`:

| Steps | What | Expected |
|---|---|---|
| 1 | No key | 401 |
| 2–3 | Admin creates projects A and B | 201, each with a `projectKey` |
| 4 | A's project key creates a bug | 201, `projectId` = A |
| 5–8 | Admin reads the bug, lists A's and B's bugs, reads project A | 200; the bug is only in A's list; A has `reportCount` 1 |
| 9–12 | A's key reads, lists, deletes, creates a project | 403 each (write-only) |
| 13–14 | B's key attaches a file to / presigns an upload for A's bug | 404 each |
| 15 | Admin key on `POST /bugs` | 403 |
| 16–17 | Admin marks it fixed; deletes A while it has a bug | 200; 409 `project_not_empty` |
| 18–19 | Rotate A's key; use the old one | 201; 401 |
| 20–24 | Cleanup: delete the bug, then both projects | 204 / 404 |

The transcript is saved to `docs/evidence/crud-test.txt`. The admin key never appears, and project keys show only as `llk_<projectId>.…<last 4>`.

📸 The terminal output.

**4.3 Leave a project and a bug in the tables**

```powershell
node scripts/test-crud.mjs --keep --out docs/evidence/crud-keep.txt
```

- 📸 DynamoDB → **Explore items** → `LumaLensProjects`, showing project A (`keyHash` is a hash, never the key; `reportCount` 1).
- 📸 DynamoDB → **Explore items** → `LumaLensReports`, showing the bug with its `projectId`.
- 📸 The bug opened, showing all attributes. Leave the page without saving.

**4.4 Create a project for your game**

```powershell
$p = Invoke-RestMethod -Method Post -Uri "$env:LUMALENS_API_URL/projects" `
  -Headers @{ 'x-lumalens-admin-key' = $env:LUMALENS_ADMIN_KEY } -ContentType 'application/json' `
  -Body '{"name":"Moon Rover","engine":"unity"}'
$p.project.id
$p.projectKey
```

The project key is shown **only here**. Put it in the game's `LumaLensConfig` → **Api Key** (see `unity-client/README.md`), not in the repo. Don't screenshot it. If it's lost or leaks: `POST /projects/<id>/key` with the admin key gives a new one and the old one stops working.

To see the game's reports: `GET /projects/<id>/bugs` with the admin key (newest first; filters `?status=`, `?buildVersion=`, `?runContext=`).

**4.5 CloudWatch logs**

- 📸 CloudWatch → **Log groups** → `/aws/lambda/lumalens-api`, showing its log streams.
- 📸 The newest log stream, showing the test requests.

---

## Step 5 — S3 bucket and uploads (Week 13, ~10 min)

Adds the screenshot/log bucket `lumalens-shots-542230` and the `POST /uploads` route. Do it in the same session as steps 1–4 (or redo them first if the lab was reset).

> ✅ **Sandbox risks: verified on 26 Nov 2026.** Two things were unknown before Week 13 and both work:
> 1. **CloudFormation as LabRole can create the S3 bucket** (`lumalens-bucket` CREATE_COMPLETE; Block Public Access, SSE-S3, lifecycle and CORS all applied as in the template), and
> 2. **S3 accepts PUTs to URLs presigned by the Lambda's LabRole session** (`--uploads` test: both S3 PUTs 200, objects stored as `image/png` / `text/plain`, AES256).
>
> 5.1 is still a quick check, since sandbox policies can change. If it fails, use the fallback next to it.

**5.1 Quick check: create the bucket stack**

In CloudShell, in `~/LumaLens` (re-run the `R=...` line from Step 1 if CloudShell restarted):

```bash
git pull
R=$(aws iam get-role --role-name LabRole --query Role.Arn --output text)
aws cloudformation create-stack --stack-name lumalens-bucket   --template-body file://infra/s3-bucket.yaml --role-arn $R
aws cloudformation wait stack-create-complete --stack-name lumalens-bucket
aws s3api get-public-access-block --bucket lumalens-shots-542230
aws s3api get-bucket-encryption --bucket lumalens-shots-542230   --query 'ServerSideEncryptionConfiguration.Rules[0].ApplyServerSideEncryptionByDefault'
```

Expected: the wait returns without error, all four public-access flags are `true`, and the encryption is `AES256`.

**Fallback if the stack fails** (ROLLBACK_COMPLETE, or an `AccessDenied` / `not authorized to perform: s3:CreateBucket` event in the stack's **Events** tab):

1. Delete the failed stack: `aws cloudformation delete-stack --stack-name lumalens-bucket`.
2. S3 console → **Create bucket**: name `lumalens-shots-542230`, region us-east-1, Object Ownership **ACLs disabled**, **Block all public access** on, Default encryption **SSE-S3**. Create it.
3. Bucket → **Management** → **Create lifecycle rule**: name `expire-logs`, prefix `logs/`, action **Expire current versions of objects** after **30** days.
4. Bucket → **Permissions** → **Cross-origin resource sharing (CORS)** → Edit, paste:

   ```json
   [{ "AllowedMethods": ["PUT", "GET"], "AllowedOrigins": ["*"], "AllowedHeaders": ["Content-Type"], "MaxAgeSeconds": 3000 }]
   ```

   (CORS only matters in a browser: `PUT` for a WebGL build's uploads, `GET` for the dashboard's log viewer. The Windows build works without it.)
5. Note in the report that the bucket was made in the console because CloudFormation couldn't.

If even the console says you can't create buckets, stop here and report it: the upload feature can't be demoed in this sandbox.

**5.2 Deploy the new code**

```bash
cd ~/LumaLens/backend && npm ci && npm test && npm run build
aws lambda update-function-code --function-name lumalens-api --zip-file fileb://dist/function.zip
aws lambda wait function-updated --function-name lumalens-api
```

(If you're starting a fresh session, Step 2's `create-function` with this new zip does the same.)

**5.3 Add `BUCKET_NAME` in the console**

1. Lambda → `lumalens-api` → **Configuration** → **Environment variables** → **Edit**.
2. **Add environment variable**: Key `BUCKET_NAME`, Value `lumalens-shots-542230`. **Keep** `TABLE_NAME`, `PROJECTS_TABLE_NAME` and `LUMALENS_ADMIN_KEY`.
3. **Save**.

> Don't do this with `aws lambda update-function-configuration --environment ...`: it **replaces every** environment variable, so it would delete the others unless you retype them (and then the admin key is in your shell history).

**5.4 Run the upload test** (your PC, same PowerShell window as Step 4)

```powershell
node scripts/test-crud.mjs --uploads --out docs/evidence/uploads-test.txt
```

Expected: the Step 4 steps, then **U1 POST 201** (with A's key), **U2/U3 POST /uploads 201**, `PASS: S3 keys are under project A's prefix`, **U4/U5 S3 PUT 200**, **U6 PUT 200**, **U7 GET 200**, `PASS: keys stored on the report`, and `RESULT: all steps passed`. Project A is left in place with the upload bug (it can't be deleted while it has bugs); project B is deleted.

This is the second quick check. If **U4/U5 return 403**:

| S3 error in the transcript | Meaning / what to do |
|---|---|
| `SignatureDoesNotMatch` | The PUT's `Content-Type` differs from the one signed. The test script sends the right one; for your own client, send exactly `contentType` |
| `AccessDenied` | LabRole's session isn't allowed to `s3:PutObject` here (sandbox risk 2). Try `aws s3 cp` of a small file to the bucket from CloudShell (that runs as the sandbox user, not LabRole). If that works but the presigned PUT doesn't, the block is on LabRole: note it in the report: the API part (U1–U3, U6–U7) is still demonstrable |
| `ExpiredToken` / `Request has expired` | More than 300 s between U2 and U4, or the sandbox session ended. Re-run |

📸 Screenshots:

- 📸 S3 → `lumalens-shots-542230` → bucket overview (region us-east-1).
- 📸 Bucket → **Permissions** → **Block public access**: all four settings **On**.
- 📸 CloudFormation → Stacks → `lumalens-bucket`: **CREATE_COMPLETE**, and its **Outputs** tab with `BucketName` (skip if you used the console fallback; screenshot the lifecycle rule instead).
- 📸 Bucket → **Objects** → `screenshots/<projectId>/` and `logs/<projectId>/`, each showing the `<bugId>` object uploaded by U4/U5.
- 📸 The terminal output of the upload test.

---

## Step 6 — Unity client end-to-end (your PC, ~10 min)

Needs Unity 6000.6.5f1 and **Unity Hub open and signed in** (batchmode gets its license from Hub). In the same PowerShell window as Step 4 (with `LUMALENS_API_URL` and `LUMALENS_ADMIN_KEY` set):

```powershell
npm run test:unity-e2e
```

The script first creates a project `Unity E2E <run id>` with the admin key, and gives Unity only that **project key** (as `LUMALENS_KEY`), the same way a game would get it. It then builds a throwaway Unity project in your temp folder, runs a PlayMode test (`runContext: editor`), then builds and runs a small Windows player (`runContext: build`; a 960×540 window opens for ~15 s). Each sends a manual report, a `Debug.LogError` and an exception. The script then checks all six arrived in the project through `GET /projects/<id>/bugs?buildVersion=e2e-…`, that the project's `reportCount` and `lastBuildVersion` moved, and prints the `envSnapshot` differences between editor and build. Expected: `RESULT: all checks passed`. The transcript is saved to `docs/evidence/unity-e2e.txt` with both keys masked, and names the project id. The project and its reports stay in the tables.

- 📸 The terminal output.
- 📸 DynamoDB → **Explore items** → `LumaLensProjects`, showing the E2E project.
- 📸 DynamoDB → **Explore items** → `LumaLensReports`, filtered on `projectId` = that project's id, showing the editor and build reports.

If only the API check needs repeating: `node scripts/unity-e2e/run.mjs --verify-only <run id> --project <project id>`.

---

## Step 7 — CORS and the WebGL loader snippet (Week 14, your PC, ~15 min)

**7.1 CORS test.** In the same PowerShell window (with `LUMALENS_API_URL` and `LUMALENS_ADMIN_KEY` set):

```powershell
npm run test:cors
```

It checks what a browser sees:
- The preflight for `POST /bugs`, `POST /uploads` and `PUT /bugs/{id}` with `x-lumalens-key`, and for `GET /projects` with `x-lumalens-admin-key`, answers 2xx and allows the origin, method and headers.
- Real responses, including a 401, carry `access-control-allow-origin`.
- The S3 bucket's preflight for a presigned screenshot `PUT` passes. For that it creates a throwaway project and bug, and deletes both at the end.

Expected: `RESULT: all checks passed`. The transcript is saved to `docs/evidence/cors-test.txt`. Without CORS on the Function URL, every preflight returns `401` and the run fails.

- 📸 The terminal output.

**7.2 WebGL load failure** (optional, needs a WebGL build). Install the LumaLens WebGL template (`webgl-snippet/README.md`), build with **Compression Format: Brotli** and **Decompression Fallback off**, and serve the build folder with a server that doesn't set `Content-Encoding`, for example `python -m http.server 8000`. Open `http://localhost:8000`: the game fails to load, and the snippet sends a report with `platform: webgl` and `envSnapshot.failure: compression` to the project. Check it with `GET /projects/<id>/bugs` and the admin key.

- 📸 The browser with the error, and DevTools → Network showing the `OPTIONS` (preflight) and `POST /bugs` (201) requests to the Function URL.
- 📸 The report in DynamoDB **Explore items**, or the `GET /projects/<id>/bugs` output.

---

## Step 8 — Dashboard (your PC, ~5 min)

Shows the projects and reports from the steps above in a browser. It needs the Function URL with CORS (Step 3) and the bucket's `GET` CORS rule (Step 5, already in the template).

```powershell
npm --prefix dashboard ci
npm run dashboard
```

Put the Function URL in `dashboard/.env.local` (git-ignored; restart `npm run dashboard` after creating it):

```
VITE_LUMALENS_API_URL=https://<url-id>.lambda-url.us-east-1.on.aws
```

Open `http://localhost:5173`: the landing page explains LumaLens without jargon. **Create account** with your name, email, a password and the invite code from Step 2, and you're signed in. (Next time: **Log in**.) The session lasts 12 hours in that tab. Open the `Unity E2E …` project from Step 6. A build report shows its screenshot and `Player.log`, and **Compare with the editor report** shows the two runs' environment side by side, with the differences highlighted.

- 📸 The landing page, and the sign-up page.
- 📸 DynamoDB → **Explore items** → `LumaLensUsers`: your account, with `passwordHash` (`scrypt$…`), never the password.
- 📸 The project's bug list.
- 📸 A build report with its screenshot and log.
- 📸 The compare view of an editor and a build report.

---

## Step 9 — Persistence after restart, and failure/recovery (CloudShell, ~5 min)

Needs the AWS CLI with the session's credentials, so run it in **CloudShell**, in `~/LumaLens` after `git pull` and a redeploy of the current code (README, Deploy step 6: the code must send the `x-lumalens-instance` header). Type the admin key instead of pasting it into a command:

```bash
read -rs LUMALENS_ADMIN_KEY && export LUMALENS_ADMIN_KEY
export LUMALENS_API_URL=https://<url-id>.lambda-url.us-east-1.on.aws
node scripts/test-recovery.mjs
```

What it does (details: [README, Deploy step 7](../README.md#7-verification-persistence-after-restart-and-failurerecovery)):
- **Persistence:** creates a project and a bug, changes the bug, restarts the Lambda (a configuration change, so every warm environment is retired) and reads both again: same data, served by a new `x-lumalens-instance`.
- **Failure:** removes `BUCKET_NAME` from the Lambda's environment. `POST /uploads` answers `500`, reading the bug still works, and CloudWatch has `BUCKET_NAME env var is not set`.
- **Recovery:** puts the environment back. `POST /uploads` answers `201` again.

The script restores the environment by itself, also on a failed step or Ctrl+C, and then deletes its project and bug. Expected: `RESULT: all checks passed`. Copy the transcript (`docs/evidence/recovery-test.txt` in CloudShell) with **Actions → Download file**.

For the video, the script runs too fast to follow, so you can also show the failure by hand in the console (Lambda → Configuration → Environment variables → remove `BUCKET_NAME`; call `POST /uploads`; CloudWatch → Log groups → `/aws/lambda/lumalens-api` → **Search log group** for `BUCKET_NAME`; add `BUCKET_NAME` = `lumalens-shots-542230` back; call again).

- 📸 The terminal output, with `P5`/`P6` (new instance, same data) and `F3`/`F5`/`F7` (500, the CloudWatch error, 201 again) visible.
- 📸 CloudWatch → `/aws/lambda/lumalens-api` → the log stream with `BUCKET_NAME env var is not set`, and one with a `cold_start` line.
- 📸 Lambda → Configuration → Environment variables after the test, showing all four variables back (values hidden or blurred).

---

## Step 10 — Cleanup (CloudShell, ~3 min)

Do this after the last screenshot and the video, before submitting:

```bash
aws lambda delete-function-url-config --function-name lumalens-api
aws lambda delete-function --function-name lumalens-api
aws s3 rm s3://lumalens-shots-542230 --recursive
aws cloudformation delete-stack --stack-name lumalens-bucket
aws cloudformation delete-stack --stack-name lumalens-table
aws cloudformation wait stack-delete-complete --stack-name lumalens-bucket
aws cloudformation wait stack-delete-complete --stack-name lumalens-table
aws logs delete-log-group --log-group-name /aws/lambda/lumalens-api
```

The bucket must be emptied first, or its stack ends in `DELETE_FAILED`. Check: `aws lambda list-functions`, `aws dynamodb list-tables` and `aws s3 ls` show nothing named `lumalens`. Then, on your PC: stop the dashboard, clear `LUMALENS_ADMIN_KEY` from the shell, remove the session's keys from `~/.aws/credentials`, and check `git status` (no `.env`, no `docs/evidence/` files staged).

- 📸 CloudFormation → Stacks, showing both stacks `DELETE_COMPLETE` (filter: Deleted).

---

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `not authorized to perform: dynamodb:CreateTable` | Created from the console or CLI as the sandbox user. Use the CloudFormation stack with `--role-arn` LabRole (Step 1) |
| `not authorized to perform: apigateway:POST` | API Gateway is blocked in AWS Academy (sandbox and Learner Lab). Use the Function URL (Step 3) |
| `500 internal_error` on every call | Handler isn't `index.handler`, or `TABLE_NAME` is wrong or missing |
| `500 internal_error` on project routes and every project-key call | `PROJECTS_TABLE_NAME` is missing (CloudWatch shows `PROJECTS_TABLE_NAME env var is not set`) |
| `500 internal_error` on `GET /projects/{id}/bugs` or `DELETE /projects/{id}` | The `byProject` index is missing or still being built. Check Step 1's last command |
| `500 internal_error` only on `POST /uploads` | `BUCKET_NAME` is missing (CloudWatch shows `BUCKET_NAME env var is not set`) |
| `404 not_found` on `POST /uploads` | The `bugId` doesn't exist, or (with a project key) belongs to another project |
| `403 forbidden` with a project key | The project key is write-only: reading, listing and deleting need the admin key |
| `403 forbidden` on `POST /bugs` with the admin key | Bugs are created with a project key, which says which project they belong to |
| `409 project_not_empty` | Delete the project's bugs first (`GET /projects/<id>/bugs`, then `DELETE /bugs/<id>`) |
| S3 PUT `403 SignatureDoesNotMatch` | Wrong `Content-Type` on the PUT |
| Bucket stack ROLLBACK_COMPLETE | LabRole can't create the bucket via CloudFormation, or the name is taken. Use the Step 5.1 fallback |
| `401` with the admin key | `LUMALENS_ADMIN_KEY` in Lambda doesn't match your PowerShell value (watch for extra spaces), or it isn't set |
| `401` with a project key | The key was rotated, the project was deleted, or the key was copied incompletely. Make a new one with `POST /projects/<id>/key` |
| `403 Forbidden` from the Function URL | One of the two `add-permission` statements is missing |
| `Unable to locate credentials` | You're in the AWS Academy page terminal. Use CloudShell |
| Timeout | Lambda timeout still at the 3 s default |
| Browser console: `blocked by CORS policy: Response to preflight request doesn't pass access control check` | The Function URL has no CORS. Run the `update-function-url-config --cors` command in Step 3 |
| Browser console: `Request header field x-lumalens-key is not allowed` | `AllowHeaders` is missing that header. Re-run the Step 3 CORS command |
| Browser console: `The 'Access-Control-Allow-Origin' header contains multiple values` | CORS headers are added twice. Don't add CORS headers in the Lambda as well as on the Function URL |
| WebGL screenshot `PUT` to S3 blocked by CORS | The bucket's CORS rule is missing (Step 5) or doesn't list the game's origin |
| Dashboard: screenshot shows but the log says "Could not read the log from S3" | The bucket's CORS rule doesn't allow `GET`. Update the `lumalens-bucket` stack with the current `infra/s3-bucket.yaml` |
| `test-recovery.mjs`: `Could not read the Lambda configuration` | No AWS CLI credentials. Run it in CloudShell |
| `test-recovery.mjs`: `the response came from a new execution environment` FAILS with `no header` | The deployed code is older than this branch. Redeploy (README, Deploy step 6) |
| `test-recovery.mjs` stopped and `POST /uploads` is still 500 | The restore failed (the script prints the variable names). Add `BUCKET_NAME` = `lumalens-shots-542230` back in the console |
| Bucket stack `DELETE_FAILED` | The bucket still has objects. `aws s3 rm s3://lumalens-shots-542230 --recursive`, then delete the stack again |
| Dashboard: "Sign-ups are closed" | `LUMALENS_INVITE_CODE` isn't set on the Lambda (Step 2) |
| Dashboard: "That invite code is not right" | It must match `LUMALENS_INVITE_CODE` exactly (watch for spaces) |
| Dashboard: "Your session has ended" right after logging in | The admin key on the Lambda changed (it signs the sessions), or the session is over 12 hours old. Log in again |
| Dashboard: `500` on sign-up or log-in | `USERS_TABLE_NAME` is missing, or the `LumaLensUsers` table isn't there yet: update the `lumalens-table` stack (Step 1) |
| Browser console: `Request header field authorization is not allowed` | The Function URL's CORS lacks `authorization`. Re-run the Step 3 CORS command |

---

## Screenshot checklist

For the final submission, take all of them again in the Learner Lab session (the Week 12–13 screenshots show the older single-key version).

- [ ] Lab session running (Learner Lab)
- [ ] CloudShell: `aws sts get-caller-identity` and region
- [ ] DynamoDB `LumaLensReports` overview (partition key `id`, on-demand)
- [ ] DynamoDB `LumaLensReports` index `byProject`, and `LumaLensProjects` overview
- [ ] CloudFormation stack `lumalens-table` CREATE_COMPLETE
- [ ] Lambda `lumalens-api` overview
- [ ] Lambda execution role LabRole
- [ ] Lambda resource-based policy for the Function URL
- [ ] Lambda Function URL configuration
- [ ] CloudWatch log group and log events
- [ ] `npm run test:crud` terminal output
- [ ] DynamoDB Explore items with the kept item, and the item detail
- [ ] DynamoDB Explore items: the kept project in `LumaLensProjects`, and its bug with `projectId`
- [ ] S3 bucket `lumalens-shots-542230` overview
- [ ] S3 Block Public Access (all four on)
- [ ] CloudFormation stack `lumalens-bucket` CREATE_COMPLETE + Outputs (or the console fallback's lifecycle rule)
- [ ] S3 objects under `screenshots/` and `logs/` after the upload test
- [ ] Upload test terminal output
- [ ] Lambda Function URL configuration showing the CORS settings
- [ ] `npm run test:cors` terminal output
- [ ] WebGL load failure: browser + DevTools Network, and the report in the project (optional)
- [ ] Dashboard: landing page, sign-up, bug list, a build report with screenshot and log, and the compare view
- [ ] DynamoDB `LumaLensUsers` item with a `scrypt$…` hash
- [ ] `test-recovery.mjs` terminal output (persistence after restart + failure/recovery)
- [ ] CloudWatch: `BUCKET_NAME env var is not set` and a `cold_start` line
- [ ] Lambda environment variables restored after the test
- [ ] Cleanup: both stacks `DELETE_COMPLETE`
