# Engine dashboard counts and inspected-room readiness

Manager and Front Office arrivals/departures use the engine's aggregate summary,
not estimates derived from the room list. Counts represent accommodation stays:

- Arrivals: confirmed stays scheduled to arrive today that have not checked in.
- Departures: checked-in stays scheduled to depart today that have not checked out.
- In-house (manager): checked-in accommodation stays whose stay dates include
  today in the hotel timezone. Long stays and today's late checkouts remain
  counted until actual checkout; historical stays with departure dates before
  today and future stays are excluded even if Mews still marks them checked in.

Scheduled times passing do not clear outstanding arrivals/departures. Cancelled,
optional, checked-out, and non-accommodation reservations are excluded as
appropriate. The engine resolves accommodation categories, scopes every query to
the mapped enterprise and services, follows pagination, and deduplicates IDs.
Day boundaries use the configured hotel timezone, including DST transitions.
No guest list is sent to Connect.

`services/connect_occupancy.py` runs independently every five minutes. It uses the
engine's read-only Mews client and existing hotel registry/upload credentials.
Snapshots are archived under `occupancy-summaries` and ingested through the existing
scoped `/api/reports/ingest` endpoint. `DailyReport.kind=occupancy` stores each
summary, so no database migration is needed. A failed fetch publishes a failed
snapshot, never an empty successful zero. The manager/Front Office-only
`GET /api/reports/occupancy` retains same-day last-known values as stale after a
failure or ten minutes without a fresh snapshot; previous-day counts are hidden.
Dashboards refresh on the report event, focus, and every minute, showing the
engine timestamp in hotel time.

Deploy backend support first, install the new Python module in the engine image,
then run `scripts/setup-occupancy.ps1 -EngineImage <immutable-image-digest>`.
The reporting identities and permissions from `setup-reporting.ps1` must already
exist. This adds a separate job/scheduler and does not change standalone report
emails, nightly housekeeping generation, or PMS data. Deploy the frontend as well.

Passing an inspection now records inspection and readiness approval atomically,
with an `auto_release` audit event and a `readiness:updated` notification. Existing
restriction checks, work/version checks, and tenant/role permissions still apply.
Inspection failure clears both approvals, marks the room as needing cleaning, and
shows the findings. New work or maintenance invalidates old approvals. Front Office
can still withdraw/reapply approval after a valid inspection; inspection itself
remains a housekeeping/manager action. No PMS availability is modified.

Mews reference: https://docs.mews.com/connector-api/operations/reservations
