"""Frequent aggregate-only dashboard updates using the reporting engine's Mews client.

No email, guest lists, accounting actions, or PMS writes are performed.
"""
import asyncio
import json
import os
import uuid
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

try:
    from services.connect_nightly import registered_hotels, archive_envelope
    from services.report_publisher import publish_envelope
except ImportError:
    from connect_nightly import registered_hotels, archive_envelope
    from report_publisher import publish_envelope

ACCOMMODATION_TYPES = {"Room", "Bed", "Dorm", "Apartment", "Suite", "Villa", "Site",
                       "Tent", "CaravanOrRV", "UnequippedCampsite", "Cabin", "Pod", "Treehouse"}


def day_window(now, zone):
    local_date = now.astimezone(ZoneInfo(zone)).date()
    start = datetime.combine(local_date, time.min, ZoneInfo(zone))
    end = datetime.combine(local_date + timedelta(days=1), time.min, ZoneInfo(zone))
    utc = lambda value: value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    return local_date.isoformat(), {"StartUtc": utc(start), "EndUtc": utc(end)}


async def fetch_all(client, endpoint, key, filters):
    """Never turn pagination failures/truncation into a successful smaller count."""
    rows, seen = [], set()
    cursor = None
    for _ in range(1000):
        limitation = {"Count": 1000}
        if cursor:
            limitation["Cursor"] = cursor
        response = await client.post(endpoint, {**filters, "Limitation": limitation})
        batch = response.get(key)
        if not isinstance(batch, list):
            raise ValueError("Invalid Mews summary response")
        rows.extend(batch)
        cursor = response.get("Cursor")
        if not cursor:
            return rows
        if cursor in seen or not batch:
            raise ValueError("Incomplete Mews pagination")
        seen.add(cursor)
    raise ValueError("Mews summary pagination limit exceeded")


def count_stays(rows, *, kind, date, zone, enterprise_id, service_ids, category_ids):
    seen = set()
    for row in rows:
        if not row.get("Id"):
            raise ValueError("Reservation identity is missing")
        if row.get("EnterpriseId") and row["EnterpriseId"] != enterprise_id:
            raise ValueError("Reservation belongs to another enterprise")
        if row.get("ServiceId") not in service_ids:
            continue
        if row.get("RequestedResourceCategoryId") not in category_ids:
            continue
        state = row.get("State")
        if kind == "arrivals":
            if state != "Confirmed" or row.get("ActualStartUtc") or row.get("ActualEndUtc"):
                continue
            scheduled = row.get("ScheduledStartUtc") or row.get("StartUtc")
        else:
            if state != "Started" or row.get("ActualEndUtc"):
                continue
            scheduled = (row.get("ScheduledEndUtc") or row.get("EndUtc")) if kind == "departures" else None
        if kind != "inHouse":
            parsed = datetime.fromisoformat((scheduled or "").replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                raise ValueError("Reservation time must include a timezone")
            if parsed.astimezone(ZoneInfo(zone)).date().isoformat() != date:
                continue
        else:
            # A stale Started state must not accumulate historical stays in today's
            # dashboard. Keep today's late checkouts until Mews records checkout.
            start = row.get("ActualStartUtc") or row.get("ScheduledStartUtc") or row.get("StartUtc")
            end = row.get("ScheduledEndUtc") or row.get("EndUtc")
            start = datetime.fromisoformat((start or "").replace("Z", "+00:00"))
            end = datetime.fromisoformat((end or "").replace("Z", "+00:00"))
            if start.tzinfo is None or end.tzinfo is None:
                raise ValueError("Reservation time must include a timezone")
            start_date = start.astimezone(ZoneInfo(zone)).date().isoformat()
            end_date = end.astimezone(ZoneInfo(zone)).date().isoformat()
            if not start_date <= date <= end_date:
                continue
        seen.add(row["Id"])
    return len(seen)


async def collect_counts(client, config, now):
    enterprise = config["enterpriseId"]
    date, window = day_window(now, config["timezone"])
    services = await fetch_all(client, "services/getAll", "Services", {"EnterpriseIds": [enterprise], "ServiceType": "Bookable"})
    bookable_ids = sorted({r["Id"] for r in services if r.get("IsActive") and r.get("EnterpriseId") == enterprise})
    if not bookable_ids or len(bookable_ids) > 1000:
        raise ValueError("Bookable services are missing or exceed the query limit")
    categories = await fetch_all(client, "resourceCategories/getAll", "ResourceCategories",
                                 {"EnterpriseIds": [enterprise], "ServiceIds": bookable_ids})
    categories = [r for r in categories if r.get("IsActive") and r.get("Type") in ACCOMMODATION_TYPES
                  and r.get("EnterpriseId") == enterprise]
    service_ids = sorted({r["ServiceId"] for r in categories if r.get("ServiceId")})
    category_ids = {r["Id"] for r in categories}
    if not service_ids:
        raise ValueError("No accommodation service is configured")
    counts = {}
    for kind, filters in (("arrivals", {"States": ["Confirmed"], "ScheduledStartUtc": window}),
                          ("departures", {"States": ["Started"], "ScheduledEndUtc": window}),
                          ("inHouse", {"States": ["Started"]})):
        rows = await fetch_all(client, "reservations/getAll/2023-06-06", "Reservations",
                               {"EnterpriseIds": [enterprise], "ServiceIds": service_ids, **filters})
        counts[kind] = count_stays(rows, kind=kind, date=date, zone=config["timezone"],
                                  enterprise_id=enterprise, service_ids=service_ids, category_ids=category_ids)
    return counts


async def run(credentials, *, client_factory, publish=publish_envelope, archive=archive_envelope, now=None):
    failures = 0
    env = {"MEWS_CREDENTIALS": json.dumps(credentials)}
    for hotel_id, config in registered_hotels(credentials):
        captured = now or datetime.now(timezone.utc)
        date, _ = day_window(captured, config["timezone"])
        client = None
        report = {"kind": "occupancy", "date": date, "status": "failed", "rows": []}
        try:
            client = client_factory(base_url=credentials["MEWS_BASE_URL"],
                                    client_token=credentials["MEWS_CLIENT_TOKEN"],
                                    access_token=credentials["MEWS_ACCESS_TOKENS"][hotel_id],
                                    write_enabled=False, hotel_timezone=config["timezone"])
            counts = await collect_counts(client, config, captured)
            report.update(status="complete", rows=[counts])
        except Exception:
            failures += 1
            print(f"Dashboard counts unavailable for hotel {hotel_id}; previous counts remain stale.")
        finally:
            if client:
                try:
                    await client.close()
                except Exception:
                    pass
        envelope = {"schema_version": 1, "hotel_id": hotel_id, "run_id": uuid.uuid4().hex,
                    "generated_at": captured.isoformat(), "reports": [report]}
        try:
            archive(envelope)
            if not publish(envelope, env=env):
                raise ValueError("Dashboard upload is not configured")
        except Exception:
            failures += 1
            print(f"Dashboard count delivery failed for hotel {hotel_id}.")
    return failures


async def main():
    from services.mews_client import MewsClient
    failures = await run(json.loads(os.environ["MEWS_CREDENTIALS"]), client_factory=MewsClient)
    if failures:
        raise SystemExit("One or more dashboard summaries need attention")


if __name__ == "__main__":
    asyncio.run(main())
