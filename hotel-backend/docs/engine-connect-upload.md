# Optional Connect report delivery

The engine remains a standalone reporting product. Existing email delivery and
JSON/PDF exports to the report bucket run as before. Connect receives an additional
structured snapshot only for hotels with Connect upload configuration.

## Automatic manager setup

Once the reporting infrastructure is configured, connecting Mews in the manager
setup provisions the report source and its upload credential automatically. The
provisioning scheduler retries every five minutes. Managers do not need to send an
HTTP request or edit the shared secret for each hotel.

The separate `hotelogx-connect-reports` Cloud Run job runs every 15 minutes and
selects registered hotels during the first 15 minutes after 04:00 in their configured
timezone. It archives the snapshot and uploads housekeeping, VIP, and departure
balance reports without running the standalone email workflow. The existing
`hotelogx-job` and its email/bucket delivery remain independent.

Deploy the backend and database migrations first, then configure the infrastructure:

```powershell
./hotel-backend/scripts/setup-reporting.ps1 `
  -EngineImage 'europe-west1-docker.pkg.dev/<project>/<repository>/<image>@sha256:<digest>' `
  -ReportsUrl 'https://<connect-backend-host>/api/reports/ingest' `
  -RulesGcsPrefix 'gs://<rules-bucket>/hotels'
```

The optional rules prefix loads `<engine-hotel-id>.json` and grants the runner read
access to that rules bucket. The configured Connect hotel timezone takes precedence
over the timezone in the rules file. Use the existing upload URL consistently;
provisioning refuses to replace a different destination automatically.

For a one-off report-only verification outside the nightly window:

```powershell
gcloud run jobs execute hotelogx-connect-reports --project=hotelogx `
  --region=europe-west1 --update-env-vars=CONNECT_REPORTS_SCHEDULED=false
```

This overrides only that execution. Check `DailyReportSource.provisioningStatus`
for `ready`, then `DailyReport` for received snapshots. Housekeeping task records
are materialized in `ReportTask` when the operational dashboard reads the report.
Rows marked `stayover_no_cleaning` remain in the report but do not become work tasks.
Distinct Mews resource IDs may share a display label; ingestion keeps those entries
separate. An entry with a reservation reference but no assigned room is retained
for staff review and cannot be assigned or started until its location is resolved.

## Destination and hotel identity

`CONNECT_REPORTS_URL` is the HTTPS URL of **Hotelogx Connect**, ending in
`/api/reports/ingest`. It is not a Neon connection string. Only the Connect backend
connects to Neon, using its own database configuration.

The engine uses the hotel ID from `app.config.hotel_id` for a single-hotel run or
the selected `HOTEL_IDS` entry for a multi-hotel run. The same exact value must be
registered as `DailyReportSource.engineHotelId` in Connect. That row's `hotelId`
links to the correct internal Connect hotel. The two products can use the same
business hotel ID without renaming existing database primary keys.

The upload credential belongs to that mapping. Connect rejects a snapshot whose
`hotel_id` does not match the credential's engine hotel ID. It never trusts a
caller-supplied Connect database hotel ID to select the destination.

## Where the report-upload credential comes from

This is a dedicated `hxr_...` credential, not a Mews token, WhatsApp token, manager
login token or Neon password. Neon stores only its hash, so the plaintext token
cannot be recovered from `DailyReportSource.tokenHash`.

**Automatic reporting:** when `REPORT_ENGINE_AUTO_PROVISION=true` on Connect,
the provisioner creates the mapping and writes the credential to Google Secret
Manager, secret `hotelogx_secrets`, under
`CONNECT_REPORTS_TOKENS["<engine-hotel-id>"]`. A successful provision has
`provisioningStatus=ready`. The manager's Automatic reports panel shows setup and
receipt status, not the credential. An authorized cloud administrator can access
the secret and configure the engine's secret references.

**Manual reporting:** while automatic provisioning is disabled, an authenticated
manager for the intended Connect hotel can call:

```http
POST /api/reports/source
Authorization: Bearer <manager-session-token>
Content-Type: application/json

{"engineHotelId":"Mercier0001"}
```

The response's `data.token` is shown only once. Store it in Secret Manager.
Calling this endpoint again rotates the credential and invalidates the old one;
it is not a read-only lookup. Automatic mode rejects this manual endpoint.
Do not paste credential values into source code, logs, screenshots or chat.

## Existing hotelogx-job configuration

### One shared JSON secret

The standard engine and publisher can both read the existing `hotelogx_secrets`
JSON. Reference that secret as the **`MEWS_CREDENTIALS` environment variable** on
the job. The Secret Manager resource name is not automatically an environment
variable name.

Example for testing only Hotel De Jonker (use the agreed exact business hotel ID):

```json
{
  "MEWS_CLIENT_TOKEN": "<existing shared Mews client token>",
  "MEWS_BASE_URL": "https://api.mews.com/api/connector/v1",
  "MEWS_ACCESS_TOKENS": {
    "Mercier0001": "<Mercier Mews access token>",
    "Southcamp0001": "<Southcamp Mews access token>",
    "HotelDeJonker0001": "<De Jonker Mews access token>"
  },
  "HOTEL_IDS": ["HotelDeJonker0001"],
  "CONNECT_REPORTS_URL": "https://<connect-backend-host>/api/reports/ingest",
  "CONNECT_REPORTS_TOKENS": {
    "HotelDeJonker0001": "<Connect-issued hxr_ upload token>"
  }
}
```

`HOTEL_IDS` selects which keys from `MEWS_ACCESS_TOKENS` to run. The same selected
key is sent as the snapshot `hotel_id` and selects the Connect upload credential.
It must also match Connect's `DailyReportSource.engineHotelId`. Hotel display names
can contain spaces, but these business IDs permit only letters, digits, underscores
and hyphens. No ID is silently renamed or normalized.

Without an explicit selector, the engine retains its existing single-hotel rules
configuration; it does not automatically run every hotel listed in the secret.
Existing `HOTEL_IDS`/`HOTEL_RULES_HOTEL_IDS` job variables override the JSON selector,
and explicit Connect job variables override the corresponding JSON fields. Remove
obsolete overrides if the shared secret should be authoritative. Existing per-hotel
rules/email recipient configuration must also select the intended hotel.

For compatibility, the previous setup that injects the JSON into one of the Mews
variables is supported too, but `MEWS_CREDENTIALS` is the clearer configuration.
No additional `CONNECT_REPORTS_HOTEL_ID` or separate token secret is needed when
using the shared token map. A Mews access token cannot authorize a Connect upload.

### Separate variables (still supported)

Deploy an image containing the updated `services/report_publisher.py` and
`main.py` publishing hook. For one hotel, configure:

| Environment variable | Value |
| --- | --- |
| `CONNECT_REPORTS_URL` | `https://<connect-backend-host>/api/reports/ingest` |
| `CONNECT_REPORTS_HOTEL_ID` | Exact engine hotel ID, e.g. `Mercier0001` |
| `CONNECT_REPORTS_TOKEN` | Secret reference containing this hotel's upload token |

For multiple hotels, instead set `CONNECT_REPORTS_TOKENS` to a secret containing
only a JSON map of engine hotel IDs to upload tokens. Do not mount the entire
`hotelogx_secrets` JSON object under that variable: the existing `main.py` publisher
expects the token map itself. Alternatively use the full JSON through
`MEWS_CREDENTIALS` as above. The dedicated `services.connect_nightly` runner
reads the full shared secret through `MEWS_CREDENTIALS`; that is a different entry
point intended for report-only Connect subscriptions.

The job service account must be able to access the referenced secret. Keep the
existing email, bucket, hotel rules and PMS configuration. Connect upload is an
additional destination; it does not switch off the original reporting product.

No upload URL means Connect is disabled. A multi-hotel token map without a hotel's
key leaves that hotel on the standalone path and reports `not_configured`; another
hotel's credential is never substituted. Check this status if a Connect subscriber
does not receive reports.

## Failure isolation and verification

After the original exports, the engine saves `connect_<hotel-id>_<run-id>.json`
and attempts to archive it to the existing bucket before sending it to Connect.
HTTP retries reuse the same snapshot. Success requires Connect to acknowledge the
expected number of reports, not merely return HTTP 200.

The standard engine logs `Connect report delivery` with `uploaded`, `disabled`,
`not_configured`, `not_applicable` or `failed`. A Connect failure does not abort
other hotels' email/export runs. Consequently, a successful overall engine job is
not proof that Connect received its reports. Check these log entries and Manager
Settings -> Automatic reports -> Last report received. In Neon, snapshots are in
`DailyReport`; their operational projection is in `ReportTask`.

If upload fails, fix the configuration and replay the private saved snapshot:

```powershell
python -m services.report_publisher --replay path/to/connect_snapshot.json
```

Replay retains the run ID and does not send emails, regenerate reports or execute
PMS/accounting actions. A bucket outage may leave the snapshot only on local disk;
Cloud Run local files are temporary, so confirm the archive exists for later replay.

Deployment configuration and upload credentials are not created by editing the
publisher files. Deploy the image and configure the mapping and secrets separately.
