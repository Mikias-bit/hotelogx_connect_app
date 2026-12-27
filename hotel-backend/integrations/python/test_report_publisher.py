import unittest
import ast
import asyncio
import json
import logging
import os
import tempfile
from contextlib import chdir
from datetime import date, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List, Optional
from unittest.mock import patch
from decimal import Decimal
try:
    from services.report_publisher import build_envelope, publish_envelope, publish_optional_report, selected_hotel_ids, connect_upload_configured
except ImportError:
    from report_publisher import build_envelope, publish_envelope, publish_optional_report, selected_hotel_ids, connect_upload_configured

def response(status=200, accepted=1):
    return SimpleNamespace(status_code=status, json=lambda: {"success": True, "data": {"accepted": accepted}})

class PublisherTests(unittest.TestCase):
    def test_shared_json_selects_only_requested_hotel_and_uses_its_connect_token(self):
        secret = {"HOTEL_IDS": ["HotelDeJonker0001"], "MEWS_ACCESS_TOKENS": {"Mercier0001": "mews-a", "HotelDeJonker0001": "mews-b"},
                  "CONNECT_REPORTS_URL": "https://connect.example/api/reports/ingest", "CONNECT_REPORTS_TOKENS": {"HotelDeJonker0001": "connect-b"}}
        env = {"MEWS_CREDENTIALS": json.dumps(secret)}
        self.assertEqual(selected_hotel_ids(env), ["HotelDeJonker0001"])
        calls = []
        with tempfile.TemporaryDirectory() as folder:
            outcome = publish_optional_report({"date": "2026-12-26", "tasks": []}, "HotelDeJonker0001", folder, env=env,
                post=lambda url, **kwargs: (calls.append(kwargs) or response()))
        self.assertEqual(outcome["status"], "uploaded")
        self.assertEqual(calls[0]["headers"]["Authorization"], "Bearer connect-b")
        self.assertEqual(calls[0]["json"]["hotel_id"], "HotelDeJonker0001")
        with patch.dict(os.environ, env, clear=True):
            self.assertTrue(connect_upload_configured("HotelDeJonker0001"))
            self.assertFalse(connect_upload_configured("Mercier0001"))

    def test_shared_json_never_selects_all_hotels_implicitly_or_uses_mews_for_upload(self):
        env = {"MEWS_CREDENTIALS": json.dumps({"MEWS_ACCESS_TOKENS": {"a": "mews-a", "b": "mews-b"}, "CONNECT_REPORTS_URL": "https://connect.example/api/reports/ingest"})}
        self.assertEqual(selected_hotel_ids(env), [])
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(publish_optional_report({"date": "2026-12-26", "tasks": []}, "a", folder, env=env,
                post=lambda *a, **k: self.fail("No Connect credential"))["status"], "not_configured")
        with self.assertRaisesRegex(ValueError, "exactly match"):
            selected_hotel_ids({**env, "HOTEL_IDS": "unknown"})
        with self.assertRaisesRegex(ValueError, "no spaces"):
            selected_hotel_ids({"MEWS_CREDENTIALS": json.dumps({"HOTEL_IDS": ["Hotel De Jonker  "]})})

    def test_shared_json_respects_explicit_overrides_and_legacy_secret_injection(self):
        secret = {"HOTEL_IDS": ["a"], "MEWS_ACCESS_TOKENS": {"a": "mews-a", "b": "mews-b"}, "CONNECT_REPORTS_URL": "https://old.example/api/reports/ingest", "CONNECT_REPORTS_TOKENS": {"b": "old"}}
        env = {"MEWS_CLIENT_TOKEN": json.dumps(secret), "HOTEL_IDS": "b", "CONNECT_REPORTS_URL": "https://new.example/api/reports/ingest", "CONNECT_REPORTS_TOKENS": '{"b":"new"}'}
        self.assertEqual(selected_hotel_ids(env), ["b"])
        def post(url, **kwargs):
            self.assertEqual(url, "https://new.example/api/reports/ingest")
            self.assertEqual(kwargs["headers"]["Authorization"], "Bearer new")
            return response()
        self.assertTrue(publish_envelope(build_envelope({"date": "2026-12-26", "tasks": []}, "b"), env=env, post=post))

    def test_daily_missing_sections_are_failed_not_empty_success(self):
        body = build_envelope({"date": "2026-05-31", "operations": {"vip": {"date": "2026-05-31", "vips": []}}}, "Mercier0001")
        self.assertEqual([r["status"] for r in body["reports"]], ["failed", "complete", "failed"])
        all_failed = build_envelope({"date": "2026-05-31", "operations": {}}, "Mercier0001")
        self.assertTrue(all(r["status"] == "failed" for r in all_failed["reports"]))
    def test_money_is_preserved_as_decimal_text(self):
        body = build_envelope({"date": "2026-05-31", "bills": [{"amount": Decimal("123.4500")}]}, "Mercier0001")
        self.assertEqual(body["reports"][0]["rows"][0]["amount"], "123.4500")
    def test_hotel_scope_must_match_credentials(self):
        body = build_envelope({"date": "2026-05-31", "vips": []}, "Mercier0001")
        with self.assertRaisesRegex(ValueError, "credential"):
            publish_envelope(body, env={"CONNECT_REPORTS_URL": "https://connect.example/api/reports/ingest", "CONNECT_REPORTS_HOTEL_ID": "other", "CONNECT_REPORTS_TOKEN": "secret"})
    def test_retry_reuses_identical_run_and_never_follows_redirects(self):
        body = build_envelope({"date": "2026-05-31", "vips": []}, "Mercier0001")
        calls = []
        def post(url, **kwargs):
            calls.append(kwargs)
            return response(503 if len(calls) == 1 else 200)
        self.assertTrue(publish_envelope(body, env={"CONNECT_REPORTS_URL": "https://connect.example/api/reports/ingest", "CONNECT_REPORTS_TOKENS": '{"Mercier0001":"secret"}'}, post=post, sleep=lambda _: None))
        self.assertEqual(calls[0]["json"], calls[1]["json"])
        self.assertFalse(calls[0]["allow_redirects"])
    def test_nonretryable_validation_errors_are_reported(self):
        body = build_envelope({"date": "2026-05-31", "tasks": []}, "Mercier0001")
        with self.assertRaisesRegex(RuntimeError, "HTTP 400"):
            publish_envelope(body, env={"CONNECT_REPORTS_URL": "https://connect.example/api/reports/ingest", "CONNECT_REPORTS_TOKENS": '{"Mercier0001":"secret"}'}, post=lambda *a, **k: type("Response", (), {"status_code":400})())

    def test_requires_acknowledgment_not_just_successful_http(self):
        body = build_envelope({"date": "2026-12-22", "vips": []}, "Mercier0001")
        with self.assertRaisesRegex(RuntimeError, "acknowledge"):
            publish_envelope(body, env={"CONNECT_REPORTS_URL": "https://connect.example/api/reports/ingest", "CONNECT_REPORTS_TOKENS": '{"Mercier0001":"secret"}'}, post=lambda *a, **k: response(accepted=0))

    def test_standalone_hotel_needs_no_connect_settings(self):
        with tempfile.TemporaryDirectory() as folder:
            status = publish_optional_report({"date": "2026-12-22", "tasks": []}, "Mercier0001", folder, env={}, post=lambda *a, **k: self.fail("No request expected"))
            self.assertEqual(status["status"], "disabled")
            self.assertEqual(list(Path(folder).iterdir()), [])

    def test_mixed_subscriptions_never_reuse_another_hotels_token(self):
        env = {"CONNECT_REPORTS_URL": "https://connect.example/api/reports/ingest", "CONNECT_REPORTS_TOKENS": '{"Mercier0001":"secret"}'}
        with tempfile.TemporaryDirectory() as folder:
            status = publish_optional_report({"date": "2026-12-22", "tasks": []}, "StandaloneHotel", folder, env=env, post=lambda *a, **k: self.fail("Must not send to another hotel"))
            self.assertEqual(status["status"], "not_configured")
        with self.assertRaisesRegex(ValueError, "hotel ID"):
            build_envelope({"hotel_id": "OtherHotel", "date": "2026-12-22", "tasks": []}, "Mercier0001")

    def test_upload_failure_retains_archived_snapshot_for_replay(self):
        env = {"CONNECT_REPORTS_URL": "https://connect.example/api/reports/ingest", "CONNECT_REPORTS_TOKENS": '{"Mercier0001":"secret"}'}
        archived, calls = [], []
        def post(url, **kwargs):
            self.assertEqual(len(archived), 1, "Archive before sending")
            calls.append(kwargs["json"])
            return response(503)
        with tempfile.TemporaryDirectory() as folder:
            status = publish_optional_report({"date": "2026-12-22", "tasks": []}, "Mercier0001", folder, env=env, archive=lambda path: archived.append(json.loads(Path(path).read_text())), post=post, sleep=lambda _: None)
            self.assertEqual(status["status"], "failed")
            saved = json.loads(Path(status["snapshot"]).read_text())
            self.assertEqual(len(calls), 3)
            self.assertTrue(all(call == saved for call in calls))
            self.assertEqual(archived, [saved])
            self.assertTrue(publish_envelope(saved, env=env, post=lambda *a, **k: response()))

    def test_archive_failure_does_not_prevent_connect_upload(self):
        env = {"CONNECT_REPORTS_URL": "https://connect.example/api/reports/ingest", "CONNECT_REPORTS_TOKENS": '{"Mercier0001":"secret"}'}
        with tempfile.TemporaryDirectory() as folder:
            def archive(path):
                raise RuntimeError("Private provider details")
            status = publish_optional_report({"date": "2026-12-22", "tasks": []}, "Mercier0001", folder, env=env, archive=archive, post=lambda *a, **k: response())
            self.assertEqual(status["status"], "uploaded")
            self.assertIn("archive_warning", status)
            self.assertNotIn("Private provider", str(status))

    def test_actual_main_keeps_email_and_bucket_exports_for_all_hotels_on_connect_failure(self):
        main_path = Path(__file__).resolve().parents[1] / "main.py"
        if not main_path.exists():
            self.skipTest("Engine main.py integration runs in the hotelogx_app checkout")
        # Execute the real entry function with fake external services, without loading
        # the engine module's credentials, logging setup or PMS clients.
        node = next(n for n in ast.parse(main_path.read_text(encoding="utf-8")).body if isinstance(n, ast.AsyncFunctionDef) and n.name == "main")
        sent, archived, uploaded = [], [], []
        class App:
            def __init__(self, path, hotel_id_override=None, **kwargs):
                self.config = SimpleNamespace(hotel_id=hotel_id_override or "Mercier0001", hotel_name="Test hotel")
                self.settings = SimpleNamespace(report_recipients=["test@example.invalid"])
                self.email_service = self.config.hotel_id
            async def run_housekeeping_report(self, target_date):
                return {"date": "2026-12-22", "tasks": [], "actions": [{"action": "email_housekeeping_report"}]}
            async def close(self): pass
        async def email(actions, service, config): sent.append(service)
        storage = SimpleNamespace(Client=lambda: SimpleNamespace(bucket=lambda name: SimpleNamespace(blob=lambda name: SimpleNamespace(upload_from_filename=lambda path: archived.append(Path(path).name)))))
        def publish(result, hotel_id, directory, **kwargs):
            self.assertIn(hotel_id, sent)
            self.assertTrue(any(name.startswith(f"reconciliation_{hotel_id}_") for name in archived))
            def post(*args, **kwargs):
                uploaded.append(hotel_id)
                return response(503)
            return publish_optional_report(result, hotel_id, directory, post=post, sleep=lambda _: None, **kwargs)
        namespace = dict(os=os, json=json, datetime=datetime, date=date, Path=Path, Dict=Dict, List=List, Optional=Optional, Any=Any,
                         HotelOGX=App, execute_email_actions=email, storage=storage, logger=logging.getLogger("publisher-test"), is_cloud_run=False,
                         SimpleDocTemplate=None, Table=None, TableStyle=None, Paragraph=None, publish_optional_report=publish, selected_hotel_ids=selected_hotel_ids)
        exec(compile(ast.Module(body=[node], type_ignores=[]), str(main_path), "exec"), namespace)
        for configured in (False, True):
            sent.clear(); archived.clear(); uploaded.clear()
            env = {"HOTEL_IDS": "Mercier0001,Southcamp0001", "REPORTS_GCS_BUCKET": "test-bucket"}
            if configured:
                env.update(CONNECT_REPORTS_URL="https://connect.example/api/reports/ingest", CONNECT_REPORTS_TOKENS='{"Mercier0001":"secret-a","Southcamp0001":"secret-b"}')
            with tempfile.TemporaryDirectory() as folder, chdir(folder), patch.dict(os.environ, env, clear=True), patch("sys.argv", ["main.py", "--mode", "housekeeping"]):
                asyncio.run(namespace["main"]())
            self.assertEqual(sent, ["Mercier0001", "Southcamp0001"])
            self.assertEqual(len([name for name in archived if name.startswith("reconciliation_")]), 2)
            self.assertEqual(len(uploaded), 6 if configured else 0)

if __name__ == '__main__': unittest.main()
