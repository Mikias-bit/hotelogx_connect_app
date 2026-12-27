param(
  [Parameter(Mandatory=$true)][string]$EngineImage,
  [string]$Project = 'hotelogx',
  [string]$Region = 'europe-west1',
  [string]$ReportsBucket = 'hotelogx_temp_result'
)
$ErrorActionPreference = 'Stop'
function Invoke-Gcloud {
  param([Parameter(ValueFromRemainingArguments=$true)][string[]]$Arguments)
  & gcloud.cmd @Arguments
  if ($LASTEXITCODE -ne 0) { throw 'Dashboard-count setup stopped because a Google Cloud command failed.' }
}
if ($EngineImage -notmatch '^europe-west1-docker\.pkg\.dev/[^\s]+@sha256:[a-f0-9]{64}$') {
  throw 'Supply an immutable engine image containing services/connect_occupancy.py.'
}
# Reuse the identities and scoped secret/bucket permissions from setup-reporting.ps1.
$runner = "hotelogx-report-runner@$Project.iam.gserviceaccount.com"
$scheduler = "hotelogx-report-scheduler@$Project.iam.gserviceaccount.com"
Invoke-Gcloud run jobs deploy hotelogx-connect-occupancy --project=$Project --region=$Region --image=$EngineImage --service-account=$runner --command=python '--args=-m,services.connect_occupancy' --update-secrets=MEWS_CREDENTIALS=hotelogx_secrets:latest --update-env-vars="MEWS_WRITE_ENABLED=false,REPORTS_GCS_BUCKET=$ReportsBucket,REPORTS_GCS_PREFIX=occupancy-summaries" --task-timeout=240s --max-retries=0 --tasks=1 --parallelism=1 --quiet
Invoke-Gcloud run jobs add-iam-policy-binding hotelogx-connect-occupancy --project=$Project --region=$Region --member="serviceAccount:$scheduler" --role=roles/run.invoker --format=none
$existing = & gcloud.cmd scheduler jobs list --project=$Project --location=$Region --filter='name:hotelogx-connect-occupancy' --format='value(name)'
if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect dashboard-count scheduler.' }
$action = if ($existing) { 'update' } else { 'create' }
$runUrl = "https://run.googleapis.com/v2/projects/$Project/locations/$Region/jobs/hotelogx-connect-occupancy:run"
Invoke-Gcloud scheduler jobs $action http hotelogx-connect-occupancy --project=$Project --location=$Region --schedule='*/5 * * * *' --time-zone=Etc/UTC --uri=$runUrl --http-method=POST --oauth-service-account-email=$scheduler --oauth-token-scope=https://www.googleapis.com/auth/cloud-platform
Write-Output 'Engine dashboard counts configured every five minutes. Nightly reports and standalone email schedules are unchanged.'
