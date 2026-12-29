param(
  [Parameter(Mandatory=$true)][string]$EngineImage,
  [string]$Project = 'hotelogx',
  [string]$EngineRegion = 'europe-west1',
  [string]$BackendRegion = 'europe-west4',
  [string]$BackendService = 'hotelogx-connect-backend',
  [string]$ReportsUrl = '',
  [string]$RulesGcsPrefix = '',
  [string]$ReportsBucket = 'hotelogx_temp_result'
)
$ErrorActionPreference = 'Stop'
function Invoke-Gcloud {
  param([Parameter(ValueFromRemainingArguments=$true)][string[]]$Arguments)
  & gcloud.cmd @Arguments
  if ($LASTEXITCODE -ne 0) { throw 'Reporting setup stopped because a Google Cloud command failed.' }
}
if ($EngineImage -notmatch '^europe-west1-docker\.pkg\.dev/[^\s]+@sha256:[a-f0-9]{64}$') {
  throw 'Supply the immutable digest of an engine image containing services/connect_nightly.py.'
}
$backendJson = & gcloud.cmd run services describe $BackendService --project=$Project --region=$BackendRegion --format=json
if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect backend service.' }
$backend = $backendJson | ConvertFrom-Json
$backendIdentity = $backend.spec.template.spec.serviceAccountName
$backendUrl = $backend.status.url
if (!$backendIdentity -or !$backendUrl) { throw 'Backend identity or URL is missing.' }
if (!$ReportsUrl) { $ReportsUrl = "$backendUrl/api/reports/ingest" }
if ($ReportsUrl -notmatch '^https://[^/?#]+/api/reports/ingest$') { throw 'Supply the HTTPS Connect report ingestion URL.' }
if ($RulesGcsPrefix -and $RulesGcsPrefix -notmatch '^gs://[a-z0-9._-]+/[^,\s]+$') { throw 'Supply a GCS prefix for per-hotel rules.' }
$runnerIdentity = "hotelogx-report-runner@$Project.iam.gserviceaccount.com"
$schedulerIdentity = "hotelogx-report-scheduler@$Project.iam.gserviceaccount.com"
foreach ($account in @('hotelogx-report-runner', 'hotelogx-report-scheduler')) {
  $existing = & gcloud.cmd iam service-accounts list --project=$Project --filter="email=$account@$Project.iam.gserviceaccount.com" --format='value(email)'
  if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect reporting service accounts.' }
  if (!$existing) { Invoke-Gcloud iam service-accounts create $account --project=$Project }
}
foreach ($role in @('roles/secretmanager.secretAccessor', 'roles/secretmanager.secretVersionAdder')) {
  Invoke-Gcloud secrets add-iam-policy-binding hotelogx_secrets --project=$Project --member="serviceAccount:$backendIdentity" --role=$role --format=none
}
Invoke-Gcloud secrets add-iam-policy-binding hotelogx_secrets --project=$Project --member="serviceAccount:$runnerIdentity" --role=roles/secretmanager.secretAccessor --format=none
Invoke-Gcloud storage buckets add-iam-policy-binding "gs://$ReportsBucket" --member="serviceAccount:$runnerIdentity" --role=roles/storage.objectCreator --format=none
# Recovery may read archived runs, and update only its own state/lease prefix.
Invoke-Gcloud storage buckets add-iam-policy-binding "gs://$ReportsBucket" --member="serviceAccount:$runnerIdentity" --role=roles/storage.objectViewer --condition="expression=resource.name.startsWith('projects/_/buckets/$ReportsBucket/objects/connect-reports/'),title=report-archive-read" --format=none
Invoke-Gcloud storage buckets add-iam-policy-binding "gs://$ReportsBucket" --member="serviceAccount:$runnerIdentity" --role=roles/storage.objectUser --condition="expression=resource.name.startsWith('projects/_/buckets/$ReportsBucket/objects/connect-reports/recovery/'),title=report-recovery-state" --format=none
if ($RulesGcsPrefix) {
  $rulesBucket = ($RulesGcsPrefix -split '/')[2]
  $rulesObjectPrefix = ($RulesGcsPrefix -replace '^gs://[^/]+/', '').TrimEnd('/') + '/'
  Invoke-Gcloud storage buckets add-iam-policy-binding "gs://$rulesBucket" --member="serviceAccount:$backendIdentity" --role=roles/storage.objectUser --condition="expression=resource.name.startsWith('projects/_/buckets/$rulesBucket/objects/$rulesObjectPrefix'),title=connect-reporting-rules" --format=none
  Invoke-Gcloud run services update $BackendService --project=$Project --region=$BackendRegion --update-env-vars="REPORT_RULES_GCS_PREFIX=$RulesGcsPrefix" --quiet
  Invoke-Gcloud storage buckets add-iam-policy-binding "gs://$rulesBucket" --member="serviceAccount:$runnerIdentity" --role=roles/storage.objectViewer --format=none
}

# Deploy the new backend code and its Prisma migration BEFORE running this setup.
$workerUrl = $ReportsUrl -replace '/ingest$', '/provision'
Invoke-Gcloud run services update $BackendService --project=$Project --region=$BackendRegion --update-env-vars="REPORT_ENGINE_AUTO_PROVISION=true,REPORT_ENGINE_PROJECT_ID=$Project,REPORT_ENGINE_SECRET_NAME=hotelogx_secrets,CONNECT_REPORTS_URL=$ReportsUrl,REPORT_ENGINE_WORKER_AUDIENCE=$workerUrl,REPORT_ENGINE_WORKER_SERVICE_ACCOUNT=$schedulerIdentity" --quiet
Invoke-Gcloud run jobs deploy hotelogx-connect-reports --project=$Project --region=$EngineRegion --image=$EngineImage --service-account=$runnerIdentity --command=python '--args=-m,services.connect_nightly' --update-secrets=MEWS_CREDENTIALS=hotelogx_secrets:latest --update-env-vars="CONNECT_REPORTS_SCHEDULED=true,CONNECT_REPORTS_RECOVERY=true,MEWS_WRITE_ENABLED=false,REPORTS_GCS_BUCKET=$ReportsBucket" --task-timeout=3600s --max-retries=0 --tasks=1 --parallelism=1 --quiet
if ($RulesGcsPrefix) {
  Invoke-Gcloud run jobs update hotelogx-connect-reports --project=$Project --region=$EngineRegion --update-env-vars="CONNECT_REPORTS_RULES_GCS_PREFIX=$RulesGcsPrefix" --quiet
}
Invoke-Gcloud run jobs add-iam-policy-binding hotelogx-connect-reports --project=$Project --region=$EngineRegion --member="serviceAccount:$schedulerIdentity" --role=roles/run.invoker --format=none
Invoke-Gcloud run services add-iam-policy-binding $BackendService --project=$Project --region=$BackendRegion --member="serviceAccount:$schedulerIdentity" --role=roles/run.invoker --format=none

# These are separate schedules; the existing hotelogx-nightly job stays untouched.
$existing = & gcloud.cmd scheduler jobs list --project=$Project --location=$EngineRegion --filter='name:hotelogx-report-provisioning' --format='value(name)'
if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect provisioning scheduler.' }
$provisionAction = if ($existing) { 'update' } else { 'create' }
Invoke-Gcloud scheduler jobs $provisionAction http hotelogx-report-provisioning --project=$Project --location=$EngineRegion --schedule='*/5 * * * *' --time-zone=Etc/UTC --uri=$workerUrl --http-method=POST --oidc-service-account-email=$schedulerIdentity --oidc-token-audience=$workerUrl --attempt-deadline=180s
$existing = & gcloud.cmd scheduler jobs list --project=$Project --location=$EngineRegion --filter='name:hotelogx-connect-reports' --format='value(name)'
if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect reporting scheduler.' }
$reportAction = if ($existing) { 'update' } else { 'create' }
$runUrl = "https://run.googleapis.com/v2/projects/$Project/locations/$EngineRegion/jobs/hotelogx-connect-reports:run"
Invoke-Gcloud scheduler jobs $reportAction http hotelogx-connect-reports --project=$Project --location=$EngineRegion --schedule='*/15 * * * *' --time-zone=Etc/UTC --uri=$runUrl --http-method=POST --oauth-service-account-email=$schedulerIdentity --oauth-token-scope=https://www.googleapis.com/auth/cloud-platform
Write-Output 'Automatic reporting configured. Each hotel is checked from 04:00 local time; missing reports retry throughout the day.'
