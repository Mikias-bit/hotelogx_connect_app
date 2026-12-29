# Daily engine reports

All hotels use the existing Neon database. DailyReportSource, DailyReport and
DailyReportReview are scoped by the authenticated Connect hotel ID. No demo hotel
is automatically mapped to a real engine hotel. New hotels need no schema changes.

## Deployment

From hotel-backend run `npm.cmd run prisma:deploy` then deploy the backend source.
Deploy the frontend build after the backend. The migration is additive and does
not seed reports or change existing tasks. The engine changes are already installed
in the sibling hotelogx_app checkout; deploy that checkout through its usual process.

## Automatic onboarding and nightly reporting

When `REPORT_ENGINE_AUTO_PROVISION=true`, a validated Mews connection also provisions
reporting. The backend merges the hotel's access token into `hotelogx_secrets`, retaining
the shared Hotelogx Mews client token and all other hotels. It reuses an existing report
source mapping, or an unambiguous engine access-token mapping; new hotels use their
Connect hotel ID. A separate generated upload credential is stored in the secret and
only its hash is stored in Neon. Mews credential rotation preserves the upload key.
Disconnecting Mews disables this hotel's automatic reporting and report ingestion.

The manager sees connection status and the last received report, never secret values.
Failed provisioning retries on the next backend reconciliation. A Google OIDC protected
`POST /api/reports/provision` endpoint allows Cloud Scheduler to retry every five minutes,
including when Cloud Run has scaled to zero. It accepts only the configured scheduler
service account and audience, not manager tokens or caller-supplied hotel IDs.

Secret updates are serialized across backend instances using a PostgreSQL advisory lock.
All automated writers of this shared JSON must use this provisioning path; do not edit
its payload concurrently in a separate process. Unrelated secret fields are preserved.
Provisioning validates the shared client token and PMS environment before updating a
hotel, so a demo connection cannot overwrite production configuration. A retry after
an interrupted database commit recovers the already-created secret credential.

### Production resources inspected on 7 December 2026

- Project: `hotelogx`.
- Existing engine job: `hotelogx-job`, `europe-west1`.
- Existing scheduler: `hotelogx-nightly`, **paused**, `0 3 * * *`, Europe/Amsterdam.
- Backend: `hotelogx-connect-backend`, `europe-west4`.
- Secret: `hotelogx_secrets`; currently has `MEWS_CLIENT_TOKEN`, `MEWS_BASE_URL`, and
  `MEWS_ACCESS_TOKENS` with Mercier0001 and Southcamp0001 entries.

The new reporting job is separate from the existing reconciliation job, which can run
accounting workflows. Onboarding must not enable those workflows implicitly.

### Deploy automatic reporting

1. Apply Prisma migrations and deploy the updated Connect backend and frontend.
2. Install the integration into the engine checkout with
   `python integrations/python/install_engine_reports.py --engine-root <engine-path>`.
   Review the engine changes and build an image containing `services/connect_nightly.py`
   and the existing strict report-generation checks. Do not include local credentials,
   hotel configuration JSON, guest CSV exports, or reports in the image/build context.
3. Run `scripts/setup-reporting.ps1 -EngineImage <immutable-image-digest>` from
   `hotel-backend`. It configures narrowly scoped Secret Manager access, a dedicated
   report runner identity, scheduler authentication, and a new `hotelogx-connect-reports`
   job. The existing job and paused scheduler are left untouched.
4. Check manager reporting status, the provisioning scheduler, and the next nightly
   execution. No business workflow is run by the setup script itself.

The script injects `hotelogx_secrets:latest` into each fresh reporting execution as
`MEWS_CREDENTIALS`; the runner discovers enabled hotels from `CONNECT_REPORTS_HOTELS`.
There is no fixed HOTEL_IDS list to maintain. A scheduler ticks every 15 minutes.
With `CONNECT_REPORTS_RECOVERY=true`, each enabled hotel is checked from 04:00 until
the end of its local day, including half-hour and quarter-hour timezones. This catches
up after a missed morning execution. Successful delivery updates Neon through
`/api/reports/ingest`, then the dashboards. Failed reports preserve the last good data.

Recovery checks the token-scoped `/api/reports/receipt?date=YYYY-MM-DD` endpoint first.
It returns only delivery status for that token's hotel, never report rows. A completed
report is skipped, including reports uploaded manually or before recovery deployment.
Housekeeping, VIP and departure balances are generated and delivered separately, so a
malformed report cannot block the other two. Generation failures never become empty
successful reports. Only missing report kinds are regenerated.

Before sending, the exact envelope and run ID are saved in GCS recovery state and an
immutable report archive. Upload retries reuse that envelope; the backend's existing
run uniqueness/checksum checks make replay idempotent. Transient failures back off
15, 30 and then 60 minutes. HTTP 4xx rejections other than 429 retry every six hours,
allowing a corrected backend or credential to recover without hammering the endpoint.
The publisher also retains its short network/429/5xx retries within an attempt.

Recovery state lives at `connect-reports/recovery/<engineHotelId>/<date>.json` in the
private reports bucket. GCS generation preconditions provide a distributed lease and
prevent stale workers overwriting a newer attempt. The lease lasts 65 minutes; keep
the Cloud Run reporting job timeout at **60 minutes or less**. The report runner needs
read access to `connect-reports/` and object read/write access only to the recovery
prefix in addition to its existing archive-create permission. `setup-reporting.ps1`
configures those conditional grants. Do not make the bucket public.

Unresolved errors produce structured `report_recovery` error logs with hotel, date,
report kind, a safe reason code and next attempt time; no guest rows or credentials.
The manager dashboard and current Daily reports view warn after 04:30 hotel time when
reports are missing, stale or failed. The warning clears on successful delivery and
also detects a scheduler outage without relying on the runner to report its failure.
These are dashboard alerts, not email or WhatsApp messages. The frontend must be
deployed to display them. A whole-day outage is not backdated into today's workflow:
the next day gets a new daily report; historical archives remain available for audit.

Deploy the backend receipt endpoint before enabling recovery on the reporting job.
Install `connect_recovery.py`, `connect_nightly.py` and `report_publisher.py` together
in the engine. The standalone email/bucket workflow and occupancy job remain separate.

The runner invokes only housekeeping, VIP and departure-balance report generation,
with PMS writes disabled, and never executes the generated email or accounting actions.
A separate general departure report is not yet a supported report kind.

Optional `CONNECT_REPORTS_RULES_GCS_PREFIX` supplies per-hotel rules named
`<engineHotelId>.json`; grant the runner read access to that rules bucket when enabled.
Each hotel has a separate local rules cache. Without that setting, the report generator
uses its built-in report rules and live room-name lookup, not another hotel's local file.
New hotels needing custom VIP thresholds/benefits require those rules to be configured.

Secret payload fields added by provisioning:

- `CONNECT_REPORTS_URL`: the configured HTTPS backend ingestion URL.
- `CONNECT_REPORTS_TOKENS`: upload credentials keyed by engine hotel ID.
- `CONNECT_REPORTS_HOTELS`: hotel mapping, Mews enterprise ID, name, timezone, currency,
  and enabled state. Never return this secret payload to the frontend.

Manual key creation remains available through the legacy API only while automatic
provisioning is disabled. It is no longer part of the manager setup screen.

## Report behavior

The engine keeps its existing JSON/PDF bucket exports, then archives and sends a
structured snapshot. Connect stores housekeeping, VIP and departure-bill snapshots
in Neon and projects them into operational tasks, VIP preparation and departure
balance follow-ups. See [report-operations.md](report-operations.md) for worker
assignment, WhatsApp execution and dashboard updates. Source history remains
available for audit. Operational completion is separate from live PMS room status.
Managers/front office see all three reports; housekeeping sees housekeeping only.
Dates use the engine hotel timezone. The latest available report is clearly dated;
older reports are flagged and users can select an explicit date.

Repeated delivery of the same run is idempotent. A reused run ID with changed
content is rejected. Older runs cannot replace newer snapshots. Missing or failed
reports never mean all-clear; the last complete snapshot remains visible with a
failure warning. A successful empty snapshot can clear old exceptions. Staff
notes and completion are stored separately; changed source content requires review
again. Completing a checklist item does not alter PMS balances or room state.

Positive unpaid balances and negative overpayments are displayed separately.
An overpayment is not proof of overcharging. Explicit overcharge rows are supported,
but the current engine does not detect incorrect pricing/overcharges independently.

## Retry and recovery

Transient upload failures retry the same snapshot up to three times. After failure,
replay the saved connect_*.json artifact with the same run ID:

    python -m services.report_publisher --replay path/to/connect_snapshot.json

Configure the same URL and scoped secret first. Do not regenerate the business
workflow to retry delivery. Snapshots contain guest information and must remain in
the existing private report storage. Logs do not include access keys or report bodies.

## Validation

    npm.cmd run test:reports
    node scripts/test-reports-database.mjs .env
    python -m unittest discover -s integrations/python -p test_report_publisher.py

In the engine checkout (pytest-asyncio required):

    python -m pytest tests/test_accounting_departure_bills.py tests/test_vip_guest_names.py tests/test_housekeeping_room_lookup.py --asyncio-mode=auto -q

In hotel-frontend: npm.cmd run lint and npm.cmd run build.

For another engine checkout, review and run integrations/python/install_engine_reports.py
with --engine-root pointing to it. The installer is tailored to this engine's current
source structure; inspect its diff before deployment.
