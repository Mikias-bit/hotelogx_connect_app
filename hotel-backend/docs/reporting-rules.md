# Manager reporting rules

Settings > Reporting rules imports the hotel's existing engine rules on first use.
Only a hotel manager can read or edit them. The destination comes from the server's
`REPORT_RULES_GCS_PREFIX` and the hotel's `DailyReportSource.engineHotelId`; the browser
cannot supply a bucket, path, enterprise or another hotel ID.

Supported settings: linen interval, additional stayover-cleaning interval (0 preserves
the previous linen-only schedule), DND notes, standard checkout hour, sofa-bed minimum
guests, baby/sofa note keywords, VIP enabled, minimum long-stay nights, long-stay-plus
reservation balance threshold, repeat-guest enabled, and benefits for each VIP type.
Repeat-guest history logic and baby-bed guest/child eligibility remain engine-defined.
The balance threshold is the PMS reservation balance, not lifetime spending.

`ReportingRules` stores the validated desired and last published settings. Each import
or save creates an immutable `ReportingRulesHistory` version with actor and timestamp.
The UI shows the last 20 versions and changed fields. Saves require the expected
version; PostgreSQL advisory locks serialize imports, edits and publication per hotel.

Publication reads the current bucket document and merges only supported fields. Other
settings (accounting, payment, email routing, runtime, rooms and custom VIP benefits)
are preserved, and are never returned to the browser. Flat, wrapped and hotel-keyed
rule files are supported. An unsupported existing value requires correction rather
than silently resetting it to a default.

GCS generation preconditions prevent overwriting concurrent bucket edits. If supported
fields changed externally, publication stops with a conflict. The manager may explicitly
import that bucket version; unpublished Connect edits are discarded and the import is
audited. Network failures remain saved as retrying; the existing five-minute reporting
provisioning worker retries them. A lost upload response is reconciled against the
desired settings without rewriting the file. The last published rules stay usable.

Rules apply when the engine next loads them for a report. Saving does not execute a
report, email, PMS write, task assignment or modification to today's work. Recovery
continues replaying already-generated snapshots with their original data. The existing
engine rules cache can retain a previous version for up to 15 minutes within a process;
fresh Cloud Run jobs load the bucket again. Already-loaded hotel rules stay fixed for
that run, so retrying another report kind in the same run uses the same rules.

Deployment order:
1. Apply `20261229000000_reporting_rules` and deploy Connect backend.
2. Set `REPORT_RULES_GCS_PREFIX` to the same prefix as the report runner's
   `CONNECT_REPORTS_RULES_GCS_PREFIX`. Give the backend service account object-user
   access restricted to that prefix. `setup-reporting.ps1` includes this setup.
3. Install `integrations/python/install_reporting_rule_support.py --engine-root ...`
   into hotelogx_app and deploy an engine image containing the change. It preserves
   existing cleaning defaults, adds configurable stayover cleaning, passes the report
   date into housekeeping, and evaluates late checkout in the hotel's timezone.
4. Deploy the frontend. Initial import is read-only against GCS; it creates the Connect
   record/history but does not publish or change the hotel's rules.

Standalone report products continue reading the same bucket file and retain their
email/archive workflow. The new stayover-cleaning setting requires the updated engine;
existing linen and VIP settings remain compatible with older engine deployments.
