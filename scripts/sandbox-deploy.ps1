<#
.SYNOPSIS
  Deploys the whole LumaLens backend into the AWS Academy sandbox in one go, and prints the API URL.

.DESCRIPTION
  The sandbox deletes every resource when a session ends, so each session starts from an empty
  account. This script does lab guide Steps 1, 2, 3 and 5 from your PC:

    1. DynamoDB tables (stack lumalens-table) and the S3 bucket (stack lumalens-bucket),
       created by CloudFormation as LabRole.
    2. Builds backend/dist/function.zip and creates (or updates) the lumalens-api Lambda with its
       four environment variables. The admin key is read from a file and never printed.
    3. The Function URL with CORS, and its two public-invoke permissions.
    4. Checks the deployment (CORS preflight, GET /projects with the admin key) and prints the URL.

  Safe to re-run in the same session: anything that already exists is updated or skipped.

  Before running: Start Lab, then paste the session's credentials from
  Details > Show > AWS CLI into %USERPROFILE%\.aws\credentials.

.PARAMETER AdminKeyFile
  File holding the admin key (one line). Created with a new random key if it doesn't exist,
  so keep it: the dashboard and scripts use the same key every session.

.PARAMETER CorsOrigins
  Allowed browser origins for the Function URL. Default "*" (fine for the course).

.PARAMETER SkipBuild
  Use the existing backend/dist/function.zip instead of running npm ci, test and build.

.PARAMETER CopyUrl
  Also copy the API URL to the clipboard.

.EXAMPLE
  .\scripts\sandbox-deploy.ps1
.EXAMPLE
  .\scripts\sandbox-deploy.ps1 -CopyUrl -SkipBuild
#>
[CmdletBinding()]
param(
  [string]$AdminKeyFile = (Join-Path $env:USERPROFILE 'lumalens-admin-key.txt'),
  [string[]]$CorsOrigins = @('*'),
  [switch]$SkipBuild,
  [switch]$CopyUrl
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3

$Region = 'us-east-1'
$FunctionName = 'lumalens-api'
$TableStack = 'lumalens-table'
$BucketStack = 'lumalens-bucket'
$BucketName = 'lumalens-shots-542230'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Step([string]$text) { Write-Host ''; Write-Host "== $text" -ForegroundColor Cyan }
function Write-Ok([string]$text) { Write-Host "   OK  $text" -ForegroundColor Green }
function Write-Note([string]$text) { Write-Host "   $text" }

function Stop-Deploy([string]$message) {
  Write-Host ''
  Write-Host "FAILED: $message" -ForegroundColor Red
  exit 1
}

# ---- Tools ---------------------------------------------------------------------------------

function Find-Exe([string]$name, [string[]]$fallbacks) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($f in $fallbacks) { if ($f -and (Test-Path $f)) { return $f } }
  return $null
}

$Aws = Find-Exe 'aws' @('C:\Program Files\Amazon\AWSCLIV2\aws.exe')
if (-not $Aws) { Stop-Deploy 'AWS CLI not found. Install it with: winget install Amazon.AWSCLI' }

# Runs the AWS CLI. Returns its output as text; throws with the CLI's message on a non-zero exit.
function Invoke-Aws {
  $argList = @($args) + @('--region', $Region)
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'   # stderr from a native exe must not become a terminating error
  try {
    $out = & $Aws @argList 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
  }
  $text = ($out -join "`n").Trim()
  if ($code -ne 0) { throw "aws $($args[0]) $($args[1]): $text" }
  return $text
}

# Like Invoke-Aws, but returns $null instead of throwing when the error text matches $pattern.
function Invoke-AwsOrNull([string]$pattern) {
  $rest = @($args)
  try { return Invoke-Aws @rest } catch {
    if ($_.Exception.Message -match $pattern) { return $null }
    throw
  }
}

function Write-TempJson([object]$value) {
  $path = Join-Path ([IO.Path]::GetTempPath()) ("lumalens-" + [Guid]::NewGuid().ToString('N') + '.json')
  [IO.File]::WriteAllText($path, ($value | ConvertTo-Json -Compress -Depth 5), $Utf8NoBom)
  return $path
}

# ---- 0. Preflight --------------------------------------------------------------------------

Write-Step 'Checking AWS credentials and the admin key'
try {
  $account = Invoke-Aws sts get-caller-identity --query Account --output text
} catch {
  Stop-Deploy ("The AWS credentials don't work: $($_.Exception.Message)`n" +
    "   Start Lab, then copy Details > Show > AWS CLI into $env:USERPROFILE\.aws\credentials.")
}
Write-Ok "AWS account $account, region $Region"

if (-not (Test-Path $AdminKeyFile) -or -not (Get-Content $AdminKeyFile -Raw -ErrorAction SilentlyContinue)) {
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $newKey = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
  [IO.File]::WriteAllText($AdminKeyFile, $newKey, $Utf8NoBom)
  Write-Note "No admin key found, so a new one was generated into $AdminKeyFile. Keep this file."
}
$AdminKey = (Get-Content $AdminKeyFile -Raw).Trim()
if ($AdminKey.Length -lt 16) { Stop-Deploy "The admin key in $AdminKeyFile is shorter than 16 characters." }
Write-Ok "Admin key read from $AdminKeyFile ($($AdminKey.Length) characters, not shown)"

$LabRoleArn = Invoke-Aws iam get-role --role-name LabRole --query Role.Arn --output text
Write-Ok "LabRole: $LabRoleArn"

# ---- 1. Tables and bucket (CloudFormation as LabRole) --------------------------------------

function Get-StackStatus([string]$name) {
  return Invoke-AwsOrNull 'does not exist' cloudformation describe-stacks --stack-name $name --query 'Stacks[0].StackStatus' --output text
}

function Show-StackFailure([string]$name) {
  $events = Invoke-AwsOrNull '.' cloudformation describe-stack-events --stack-name $name `
    --query "StackEvents[?contains(ResourceStatus,'FAILED')].[LogicalResourceId,ResourceStatusReason]" --output text
  if ($events) { Write-Note "Failure events:`n$events" }
}

function Set-Stack([string]$name, [string]$template) {
  $templateUri = 'file://' + (Join-Path $RepoRoot $template).Replace('\', '/')
  $status = Get-StackStatus $name
  if (-not $status) {
    Write-Note "Creating stack $name..."
    Invoke-Aws cloudformation create-stack --stack-name $name --template-body $templateUri --role-arn $LabRoleArn | Out-Null
    try { Invoke-Aws cloudformation wait stack-create-complete --stack-name $name | Out-Null } catch {
      Show-StackFailure $name
      Stop-Deploy "Stack $name was not created. Delete it (aws cloudformation delete-stack --stack-name $name) and see the lab guide."
    }
    Write-Ok "$name created"
    return
  }
  if ($status -match 'ROLLBACK_COMPLETE$|FAILED$') {
    Show-StackFailure $name
    Stop-Deploy "Stack $name is in state $status. Delete it with: aws cloudformation delete-stack --stack-name $name, then re-run."
  }
  if ($status -match 'IN_PROGRESS$') { Stop-Deploy "Stack $name is busy ($status). Wait a minute and re-run." }

  Write-Note "Stack $name exists ($status); applying the current template..."
  $changed = Invoke-AwsOrNull 'No updates are to be performed' cloudformation update-stack --stack-name $name `
    --template-body $templateUri --role-arn $LabRoleArn
  if ($null -eq $changed) { Write-Ok "$name already up to date"; return }
  try { Invoke-Aws cloudformation wait stack-update-complete --stack-name $name | Out-Null } catch {
    Show-StackFailure $name
    Stop-Deploy "Stack $name failed to update."
  }
  Write-Ok "$name updated"
}

Write-Step 'Step 1: DynamoDB tables and S3 bucket (CloudFormation as LabRole)'
Set-Stack $TableStack 'infra/dynamodb-table.yaml'
Set-Stack $BucketStack 'infra/s3-bucket.yaml'

# The byProject index can still be building right after the stack completes.
for ($i = 0; $i -lt 30; $i++) {
  $gsi = Invoke-Aws dynamodb describe-table --table-name LumaLensReports --query "Table.GlobalSecondaryIndexes[?IndexName=='byProject'].IndexStatus | [0]" --output text
  if ($gsi -eq 'ACTIVE') { break }
  Start-Sleep -Seconds 5
}
if ($gsi -ne 'ACTIVE') { Stop-Deploy "The byProject index is still $gsi. Re-run in a minute." }
Write-Ok 'Tables LumaLensReports (index byProject) and LumaLensProjects are ACTIVE'
$corsMethods = Invoke-Aws s3api get-bucket-cors --bucket $BucketName --query 'CORSRules[0].AllowedMethods' --output text
Write-Ok "Bucket $BucketName, CORS methods: $corsMethods"

# ---- 2. Lambda ------------------------------------------------------------------------------

Write-Step 'Step 2: Lambda function'
$zip = Join-Path $RepoRoot 'backend\dist\function.zip'
if (-not $SkipBuild) {
  $npm = Find-Exe 'npm' @((Get-ChildItem "$env:APPDATA\fnm\node-versions" -Recurse -Filter npm.cmd -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName))
  if (-not $npm) { Stop-Deploy 'npm not found. Install Node.js 20+, or use -SkipBuild with an existing backend\dist\function.zip.' }
  $env:Path = (Split-Path $npm) + ';' + $env:Path
  $backend = Join-Path $RepoRoot 'backend'
  foreach ($npmArgs in @(@('ci', '--no-audit', '--no-fund'), @('test'), @('run', 'build'))) {
    Write-Note ("npm " + ($npmArgs -join ' ') + '...')
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $out = & $npm --prefix $backend @npmArgs 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $previous
    if ($code -ne 0) { Write-Note (($out | Select-Object -Last 20) -join "`n"); Stop-Deploy "npm $($npmArgs -join ' ') failed." }
  }
  Write-Ok 'Backend tested and built'
}
if (-not (Test-Path $zip)) { Stop-Deploy "Missing $zip. Run without -SkipBuild." }

$envFile = Write-TempJson @{ Variables = @{
    TABLE_NAME = 'LumaLensReports'
    PROJECTS_TABLE_NAME = 'LumaLensProjects'
    BUCKET_NAME = $BucketName
    LUMALENS_ADMIN_KEY = $AdminKey
  } }
try {
  $exists = Invoke-AwsOrNull 'ResourceNotFoundException' lambda get-function --function-name $FunctionName --query 'Configuration.FunctionName' --output text
  if (-not $exists) {
    Write-Note "Creating $FunctionName..."
    # A freshly created role can take a few seconds to be usable by Lambda; retry briefly.
    for ($i = 1; $i -le 5; $i++) {
      try {
        Invoke-Aws lambda create-function --function-name $FunctionName --runtime nodejs20.x --architectures x86_64 `
          --handler index.handler --role $LabRoleArn --timeout 10 --environment "file://$envFile" `
          --zip-file "fileb://$zip" --query FunctionName --output text | Out-Null
        break
      } catch {
        if ($i -eq 5 -or $_.Exception.Message -notmatch 'cannot be assumed|InvalidParameterValue') { throw }
        Start-Sleep -Seconds 5
      }
    }
    Invoke-Aws lambda wait function-active --function-name $FunctionName | Out-Null
    Write-Ok "$FunctionName created"
  } else {
    Write-Note "$FunctionName exists; updating code and environment..."
    Invoke-Aws lambda update-function-code --function-name $FunctionName --zip-file "fileb://$zip" --query FunctionName --output text | Out-Null
    Invoke-Aws lambda wait function-updated --function-name $FunctionName | Out-Null
    # Sets all four variables (update-function-configuration replaces the whole set).
    Invoke-Aws lambda update-function-configuration --function-name $FunctionName --timeout 10 `
      --environment "file://$envFile" --query FunctionName --output text | Out-Null
    Invoke-Aws lambda wait function-updated --function-name $FunctionName | Out-Null
    Write-Ok "$FunctionName updated"
  }
} finally {
  Remove-Item $envFile -Force -ErrorAction SilentlyContinue
}
Write-Ok 'Environment: TABLE_NAME, PROJECTS_TABLE_NAME, BUCKET_NAME, LUMALENS_ADMIN_KEY (value not shown)'

# ---- 3. Function URL with CORS --------------------------------------------------------------

Write-Step 'Step 3: Function URL with CORS'
foreach ($perm in @(
    @('FunctionUrlPublic', '--action', 'lambda:InvokeFunctionUrl', '--function-url-auth-type', 'NONE'),
    @('FunctionUrlInvoke', '--action', 'lambda:InvokeFunction', '--invoked-via-function-url'))) {
  $sid = $perm[0]
  $rest = $perm[1..($perm.Count - 1)]
  $added = Invoke-AwsOrNull 'ResourceConflictException|already exists' lambda add-permission --function-name $FunctionName `
    --statement-id $sid --principal '*' @rest
  if ($added) { Write-Ok "Permission $sid added" } else { Write-Ok "Permission $sid already there" }
}

$corsFile = Write-TempJson @{
  AllowOrigins = $CorsOrigins
  AllowMethods = @('GET', 'POST', 'PUT', 'DELETE')
  AllowHeaders = @('content-type', 'x-lumalens-key', 'x-lumalens-admin-key')
  MaxAge = 3600
}
try {
  $url = Invoke-AwsOrNull 'ResourceNotFoundException' lambda get-function-url-config --function-name $FunctionName --query FunctionUrl --output text
  if (-not $url) {
    $url = Invoke-Aws lambda create-function-url-config --function-name $FunctionName --auth-type NONE `
      --cors "file://$corsFile" --query FunctionUrl --output text
    Write-Ok 'Function URL created'
  } else {
    Invoke-Aws lambda update-function-url-config --function-name $FunctionName --auth-type NONE `
      --cors "file://$corsFile" --query FunctionUrl --output text | Out-Null
    Write-Ok 'Function URL already there; CORS updated'
  }
} finally {
  Remove-Item $corsFile -Force -ErrorAction SilentlyContinue
}
$ApiUrl = $url.Trim().TrimEnd('/')
Write-Ok ("CORS origins: " + ($CorsOrigins -join ', '))

# ---- 4. Check ------------------------------------------------------------------------------

Write-Step 'Step 4: Checking the deployment'
$ok = $false
for ($i = 1; $i -le 12; $i++) {
  try {
    $res = Invoke-WebRequest -Uri "$ApiUrl/projects" -Headers @{ 'x-lumalens-admin-key' = $AdminKey } -UseBasicParsing -TimeoutSec 15
    if ($res.StatusCode -eq 200) { $ok = $true; break }
  } catch {
    $response = $_.Exception.PSObject.Properties['Response']
    $status = if ($response -and $response.Value) { [int]$response.Value.StatusCode } else { 0 }
    # Right after creation the URL and its permissions take a few seconds to apply (403).
    if ($status -eq 401) { Stop-Deploy 'GET /projects returned 401: the Lambda rejected the admin key.' }
  }
  Start-Sleep -Seconds 5
}
if (-not $ok) { Stop-Deploy "GET $ApiUrl/projects did not return 200 within a minute. Re-run the script, or check CloudWatch Logs for $FunctionName." }
Write-Ok 'GET /projects with the admin key: 200'

try {
  $pre = Invoke-WebRequest -Uri "$ApiUrl/bugs" -Method Options -UseBasicParsing -TimeoutSec 15 -Headers @{
    'Origin' = 'https://lumalens-deploy-check.example'
    'Access-Control-Request-Method' = 'POST'
    'Access-Control-Request-Headers' = 'content-type,x-lumalens-key'
  }
  $allow = $pre.Headers['Access-Control-Allow-Origin']
  if ($allow) { Write-Ok "CORS preflight: $($pre.StatusCode), allow-origin $allow" }
  else { Write-Note "CORS preflight answered $($pre.StatusCode) without allow-origin (expected if -CorsOrigins doesn't include the test origin)." }
} catch {
  Write-Note "CORS preflight check failed: $($_.Exception.Message). Run npm run test:cors for details."
}

# ---- Done ----------------------------------------------------------------------------------

Write-Host ''
Write-Host 'LumaLens is deployed.' -ForegroundColor Green
Write-Host ''
Write-Host '   API URL:   ' -NoNewline
Write-Host $ApiUrl -ForegroundColor Yellow
Write-Host "   Admin key: in $AdminKeyFile (unchanged between sessions)"
if ($CopyUrl) { Set-Clipboard -Value $ApiUrl; Write-Host '   (API URL copied to the clipboard)' }
Write-Host ''
Write-Host '   Next:'
Write-Host '   - Dashboard:  npm run dashboard, then paste the API URL (the admin key is the same as before).'
Write-Host "   - Tests:      `$env:LUMALENS_API_URL = '$ApiUrl'"
Write-Host "                 `$env:LUMALENS_ADMIN_KEY = (Get-Content '$AdminKeyFile' -Raw).Trim()"
Write-Host '                 npm run test:crud; npm run test:cors; npm run test:unity-e2e'
Write-Host '   - Unity:      create a project in the dashboard and paste its llk_ key and this URL into LumaLensConfig.'
Write-Host ''
Write-Host '   Everything above is deleted when the sandbox session ends; run this script again next session.'
