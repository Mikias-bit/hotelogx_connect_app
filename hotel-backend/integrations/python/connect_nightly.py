"""Nightly, report-only runner. Cloud Run injects hotelogx_secrets as MEWS_CREDENTIALS."""
import asyncio
import json
import os
import re
from datetime import datetime
from zoneinfo import ZoneInfo

try:
    from services.report_publisher import build_envelope, publish_envelope
except ImportError:
    from report_publisher import build_envelope, publish_envelope


def registered_hotels(credentials, *, scheduled=False, now=None):
    registry = credentials.get("CONNECT_REPORTS_HOTELS", {})
    if not isinstance(registry, dict):
        raise ValueError("Invalid reporting registry")
    for hotel_id, config in registry.items():
        if not isinstance(config, dict) or not config.get("enabled"):
            continue
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,120}", hotel_id):
            raise ValueError("Invalid reporting hotel ID")
        if not credentials.get("MEWS_ACCESS_TOKENS", {}).get(hotel_id):
            raise ValueError("Hotel reporting credentials are incomplete")
        if not credentials.get("CONNECT_REPORTS_TOKENS", {}).get(hotel_id):
            raise ValueError("Hotel reporting upload credentials are incomplete")
        timezone = ZoneInfo(config["timezone"])
        local_now = now.astimezone(timezone) if now else datetime.now(timezone)
        # Scheduler ticks every 15 minutes; include half/quarter-hour timezones.
        if scheduled and (local_now.hour != 4 or local_now.minute >= 15):
            continue
        yield hotel_id, config


async def generate_reports(app, target_date, kinds=None):
    operations = {}
    for kind, method in (
        ("housekeeping", "run_housekeeping_report"),
        ("vip", "run_vip_report"),
        ("departure_bills", "run_departure_bills_check"),
    ):
        if kinds is not None and kind not in kinds:
            continue
        try:
            operations[kind] = await getattr(app, method)(target_date)
        except Exception:
            # Failure must not become an empty successful report or prevent other reports.
            operations[kind] = {"date": target_date.isoformat(), "status": "failed"}
    return {"date": target_date.isoformat(), "operations": operations}


def archive_envelope(envelope):
    from google.cloud import storage
    bucket = os.environ["REPORTS_GCS_BUCKET"]
    prefix = os.getenv("REPORTS_GCS_PREFIX", "connect-reports").strip("/")
    name = f"{prefix}/{envelope['hotel_id']}/{envelope['run_id']}.json"
    from google.api_core.exceptions import PreconditionFailed
    blob = storage.Client().bucket(bucket).blob(name)
    try:
        blob.upload_from_string(json.dumps(envelope), content_type="application/json", if_generation_match=0)
    except PreconditionFailed:
        if json.loads(blob.download_as_text()) != envelope:
            raise RuntimeError("Archived run has different content") from None


async def run(credentials, *, app_factory, rules_loader=None, archive=archive_envelope, publish=publish_envelope, scheduled=False):
    url = credentials.get("CONNECT_REPORTS_URL", "")
    if not re.fullmatch(r"https://[^?#]+/api/reports/ingest", url):
        raise ValueError("Reporting upload URL is missing or invalid")
    # Do not inherit single-hotel credentials or a timezone from another job.
    os.environ["MEWS_CREDENTIALS"] = json.dumps(credentials)
    os.environ["CONNECT_REPORTS_URL"] = url
    os.environ["CONNECT_REPORTS_TOKENS"] = json.dumps(credentials.get("CONNECT_REPORTS_TOKENS", {}))
    os.environ["MEWS_WRITE_ENABLED"] = "false"
    failures = 0
    for hotel_id, config in registered_hotels(credentials, scheduled=scheduled):
        app = None
        try:
            os.environ["HOTEL_TIMEZONE"] = config["timezone"]
            rules = rules_loader(hotel_id) if rules_loader else {}
            rules = dict(rules or {})
            if rules.get("hotel_id") and rules["hotel_id"] != hotel_id:
                raise ValueError("Hotel rules belong to a different hotel")
            if rules.get("enterprise_id") and rules["enterprise_id"] != config["enterpriseId"]:
                raise ValueError("Hotel rules belong to a different enterprise")
            rules.update(hotel_id=hotel_id, hotel_name=config["name"], enterprise_id=config["enterpriseId"], timezone=config["timezone"])
            rules["runtime"] = {**rules.get("runtime", {}), "mews_write_enabled": False}
            rules["housekeeping_rules"] = {**rules.get("housekeeping_rules", {}), "resolve_room_names_with_resources": True}
            app = app_factory(
                "config/config.yaml", hotel_id_override=hotel_id,
                hotel_name_override=config["name"], hotel_rules_override=rules,
            )
            target_date = datetime.now(ZoneInfo(config["timezone"])).date()
            result = await generate_reports(app, target_date)
            envelope = build_envelope(result, hotel_id)
            # Archive before delivery so a failed upload can replay this exact run.
            archive(envelope)
            if not publish(envelope):
                raise RuntimeError("Report upload not configured")
            if any(report["status"] == "failed" for report in envelope["reports"]):
                failures += 1
        except Exception:
            failures += 1
            print(f"Reporting failed for hotel {hotel_id}; other hotels will continue.")
        finally:
            if app is not None:
                try:
                    await app.close()
                except Exception:
                    failures += 1
    return failures


async def main():
    from main import HotelOGX, load_hotel_rules_from_gcs
    credentials = json.loads(os.environ["MEWS_CREDENTIALS"])

    def load_rules(hotel_id):
        # A per-hotel rules file is optional; never fall back to another hotel's local rules.
        prefix = os.getenv("CONNECT_REPORTS_RULES_GCS_PREFIX")
        if not prefix:
            return {}
        return load_hotel_rules_from_gcs(f"{prefix.rstrip('/')}/{hotel_id}.json", hotel_id,
            cache_path=f"/tmp/connect_rules_{hotel_id}.json")

    if os.getenv("CONNECT_REPORTS_RECOVERY") == "true":
        from services.connect_recovery import run_recovery
        failures = await run_recovery(credentials, app_factory=HotelOGX, rules_loader=load_rules,
                                      scheduled=os.getenv("CONNECT_REPORTS_SCHEDULED") == "true")
    else:
        failures = await run(credentials, app_factory=HotelOGX, rules_loader=load_rules, scheduled=os.getenv("CONNECT_REPORTS_SCHEDULED") == "true")
    if failures:
        raise SystemExit("One or more hotels need reporting attention")


if __name__ == "__main__":
    asyncio.run(main())
