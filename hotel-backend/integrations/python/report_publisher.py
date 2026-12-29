"""Publish daily engine snapshots to Hotelogx Connect; no database credentials required."""
import json
import os
import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
import requests

KINDS = {"housekeeping": "tasks", "vip": "vips", "departure_bills": "bills"}


class ReportDeliveryError(RuntimeError):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status

def shared_credentials(env):
    """Cloud Run injects hotelogx_secrets as MEWS_CREDENTIALS (never fetch secrets here)."""
    raw = env.get("MEWS_CREDENTIALS", "")
    if not raw:
        raw = next((env.get(key, "") for key in ("MEWS_BASE_URL", "MEWS_CLIENT_TOKEN", "MEWS_ACCESS_TOKEN")
                    if env.get(key, "").lstrip().startswith("{")), "")
    if not raw:
        return {}
    try:
        value = json.loads(raw)
    except (ValueError, TypeError):
        raise ValueError("The shared hotel secret must contain valid JSON") from None
    if not isinstance(value, dict):
        raise ValueError("The shared hotel secret must be a JSON object")
    return value


def report_settings(env):
    # Explicit job settings override the shared JSON; never substitute a Mews token.
    effective = dict(env)
    secret = shared_credentials(env)
    for key in ("CONNECT_REPORTS_URL", "CONNECT_REPORTS_HOTEL_ID", "CONNECT_REPORTS_TOKEN", "CONNECT_REPORTS_TOKENS"):
        if key not in effective and key in secret:
            effective[key] = json.dumps(secret[key]) if key == "CONNECT_REPORTS_TOKENS" else secret[key]
    return effective


def selected_hotel_ids(env=None):
    env = os.environ if env is None else env
    explicit = env.get("HOTEL_IDS") or env.get("HOTEL_RULES_HOTEL_IDS")
    secret = shared_credentials(env)
    selected = explicit or secret.get("HOTEL_IDS") or []
    if isinstance(selected, str):
        selected = [item.strip() for item in selected.split(",") if item.strip()]
    if not isinstance(selected, list) or any(not isinstance(item, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,120}", item) for item in selected):
        raise ValueError("HOTEL_IDS must contain hotel IDs with letters, digits, underscores or hyphens; no spaces")
    tokens = secret.get("MEWS_ACCESS_TOKENS") or secret.get("mews_access_tokens") or {}
    if tokens and (not isinstance(tokens, dict) or any(item not in tokens for item in selected)):
        raise ValueError("Each selected hotel ID must exactly match a MEWS_ACCESS_TOKENS key in the shared secret")
    # No automatic iteration over every credential: preserve the existing configured
    # single-hotel run unless the operator explicitly selects hotels.
    return list(dict.fromkeys(selected))


def connect_upload_configured(hotel_id):
    try:
        env = report_settings(os.environ)
        return bool(env.get("CONNECT_REPORTS_URL") and _credential(hotel_id, env))
    except (ValueError, TypeError, AttributeError):
        return False

def build_envelope(result, hotel_id, *, run_id=None, generated_at=None):
    if not isinstance(hotel_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,120}", hotel_id):
        raise ValueError("An explicit engine hotel ID is required")
    if result.get("hotel_id") and result["hotel_id"] != hotel_id:
        raise ValueError("Report hotel ID does not match the running hotel")
    operations = result.get("operations")
    if operations is None:
        operations = {kind: result for kind, key in KINDS.items() if key in result}
    if "operations" not in result and (not operations or not any(kind in operations for kind in KINDS)):
        return None
    reports = []
    for kind, key in KINDS.items():
        section = operations.get(kind)
        if section is None and "operations" not in result:
            continue
        date = (section or {}).get("date") or result.get("date")
        if not date:
            raise ValueError("Report date is required; it must not default to upload day")
        valid = isinstance(section, dict) and isinstance(section.get(key), list) and not section.get("error") and section.get("status") != "failed"
        reports.append({"kind": kind, "date": str(date), "status": "complete" if valid else "failed", "rows": section[key] if valid else []})
    return json.loads(json.dumps({"schema_version": 1, "hotel_id": hotel_id, "run_id": run_id or uuid.uuid4().hex,
            "generated_at": generated_at or datetime.now(timezone.utc).isoformat(), "reports": reports}, default=str))

def _credential(hotel_id, env):
    tokens = json.loads(env.get("CONNECT_REPORTS_TOKENS", "{}"))
    if not isinstance(tokens, dict):
        raise ValueError("CONNECT_REPORTS_TOKENS must map engine hotel IDs to upload credentials")
    token = tokens.get(hotel_id)
    if not token and env.get("CONNECT_REPORTS_HOTEL_ID") == hotel_id:
        token = env.get("CONNECT_REPORTS_TOKEN")
    return token if isinstance(token, str) and token.strip() else None


def publish_envelope(envelope, *, env=None, post=None, sleep=time.sleep):
    env = report_settings(os.environ if env is None else env)
    url = env.get("CONNECT_REPORTS_URL", "").strip()
    if not url:
        return False
    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path != "/api/reports/ingest":
        raise ValueError("CONNECT_REPORTS_URL must be the HTTPS Connect report ingestion endpoint")
    token = _credential(envelope["hotel_id"], env)
    if not token:
        raise ValueError("No Connect report credential configured for this engine hotel ID")
    post = post or requests.post
    # The identical envelope is retried, so the backend unique run key prevents duplicates.
    for attempt in range(3):
        try:
            response = post(url, json=envelope, headers={"Authorization": "Bearer " + token}, timeout=(10, 45), allow_redirects=False)
        except requests.RequestException:
            if attempt == 2:
                raise RuntimeError("Connect report upload failed; replay the saved snapshot") from None
        else:
            if 200 <= response.status_code < 300:
                try:
                    acknowledgment = response.json()
                    confirmed = acknowledgment.get("success") is True and acknowledgment.get("data", {}).get("accepted") == len(envelope["reports"])
                except (ValueError, AttributeError, TypeError):
                    confirmed = False
                if not confirmed:
                    raise RuntimeError("Connect did not acknowledge the report snapshot; replay the saved snapshot after checking the upload endpoint")
                return True
            if response.status_code != 429 and response.status_code < 500:
                raise ReportDeliveryError(f"Connect rejected the report (HTTP {response.status_code}); check hotel mapping and report fields", response.status_code)
            if attempt == 2:
                raise RuntimeError(f"Connect report upload failed (HTTP {response.status_code}); replay the saved snapshot")
        sleep(2 ** attempt)
    return False

def persist_and_publish(result, hotel_id, output_path):
    if not report_settings(os.environ).get("CONNECT_REPORTS_URL"):
        return None
    envelope = build_envelope(result, hotel_id)
    if envelope is None:
        return None
    path = Path(output_path)
    path.write_text(json.dumps(envelope, default=str), encoding="utf-8")
    publish_envelope(envelope)
    return path


def publish_optional_report(result, hotel_id, directory, *, archive=None, env=None, post=None, sleep=time.sleep):
    """Independent Connect delivery, after the engine's email and report exports.

    Never fail the standalone reporting run. Retain the exact envelope before any
    HTTP attempt so an operator can replay it without repeating emails or PMS work.
    Absence of a hotel-specific credential leaves that hotel on the standalone path.
    """
    env = os.environ if env is None else env
    outcome = {"hotel_id": hotel_id, "status": "disabled", "snapshot": None, "reason": "Connect upload is not configured"}
    try:
        env = report_settings(env)
        if not env.get("CONNECT_REPORTS_URL", "").strip():
            return outcome
        if not _credential(hotel_id, env):
            return {**outcome, "status": "not_configured", "reason": "No upload credential is configured for this exact engine hotel ID"}
        envelope = build_envelope(result, hotel_id)
        if envelope is None:
            return {**outcome, "status": "not_applicable", "reason": "This report kind is not uploaded to Connect"}
        folder = Path(directory)
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"connect_{hotel_id}_{envelope['run_id']}.json"
        path.write_text(json.dumps(envelope, default=str), encoding="utf-8")
        outcome.update(status="failed", snapshot=str(path), reason="Connect upload failed; check the configuration and replay the saved snapshot")
        if archive:
            try:
                archive(str(path))
            except Exception:
                # Bucket delivery and Connect delivery are independent destinations.
                outcome["archive_warning"] = "Connect snapshot could not be archived; local snapshot retained"
        publish_envelope(envelope, env=env, post=post, sleep=sleep)
        outcome.update(status="uploaded", reason="Connect acknowledged the snapshot")
    except Exception:
        # Do not log exception bodies: a provider/client error can contain credentials
        # or guest information. Existing JSON/PDF exports and emails remain intact.
        outcome.update(status="failed", reason="Connect upload failed; check hotel mapping, upload credentials and endpoint, then replay any saved snapshot")
    return outcome

if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--replay", required=True, help="Saved Connect snapshot JSON; retain its run ID")
    args = parser.parse_args()
    envelope = json.loads(Path(args.replay).read_text(encoding="utf-8"))
    if not publish_envelope(envelope):
        raise SystemExit("CONNECT_REPORTS_URL is not configured")
    print("Daily report snapshot accepted")
