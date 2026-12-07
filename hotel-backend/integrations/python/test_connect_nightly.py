import asyncio
import copy
import os
import unittest
from datetime import datetime, timezone
from unittest.mock import patch
from connect_nightly import registered_hotels, run


def credentials():
    return {
        "CONNECT_REPORTS_URL": "https://connect.example/api/reports/ingest",
        "MEWS_ACCESS_TOKENS": {"a": "access-a", "b": "access-b"},
        "CONNECT_REPORTS_TOKENS": {"a": "token-a", "b": "token-b"},
        "CONNECT_REPORTS_HOTELS": {
            key: {"enabled": True, "name": key, "enterpriseId": key, "timezone": "Europe/Amsterdam"}
            for key in ("a", "b")
        },
    }


class App:
    def __init__(self, path, **kwargs):
        self.hotel_id = kwargs["hotel_id_override"]
        self.closed = False
        assert kwargs["hotel_rules_override"]["runtime"]["mews_write_enabled"] is False

    async def run_housekeeping_report(self, target):
        return {"date": str(target), "tasks": []}

    async def run_vip_report(self, target):
        if self.hotel_id == "a":
            raise RuntimeError("Private failure detail")
        return {"date": str(target), "vips": []}

    async def run_departure_bills_check(self, target):
        return {"date": str(target), "bills": []}

    async def close(self):
        self.closed = True


class NightlyTests(unittest.TestCase):
    def test_schedule_uses_each_hotels_local_four_am_including_quarter_hour_zones(self):
        config = credentials()
        config['CONNECT_REPORTS_HOTELS']['b']['timezone'] = 'Asia/Kathmandu'
        amsterdam_four = datetime(2026, 12, 7, 3, 0, tzinfo=timezone.utc)
        kathmandu_four = datetime(2026, 12, 6, 22, 15, tzinfo=timezone.utc)
        self.assertEqual([x[0] for x in registered_hotels(config, scheduled=True, now=amsterdam_four)], ['a'])
        self.assertEqual([x[0] for x in registered_hotels(config, scheduled=True, now=kathmandu_four)], ['b'])
        off_schedule = datetime(2026, 12, 7, 3, 15, tzinfo=timezone.utc)
        self.assertEqual(list(registered_hotels(config, scheduled=True, now=off_schedule)), [])

    def test_discovers_new_hotels_and_skips_disabled(self):
        config = credentials()
        self.assertEqual([x[0] for x in registered_hotels(config)], ["a", "b"])
        config["CONNECT_REPORTS_HOTELS"]["a"]["enabled"] = False
        self.assertEqual([x[0] for x in registered_hotels(config)], ["b"])

    def test_partial_failure_is_published_and_other_hotels_continue(self):
        events, apps = [], []
        def factory(*args, **kwargs):
            app = App(*args, **kwargs)
            apps.append(app)
            return app
        with patch.dict(os.environ, {}, clear=True):
            count = asyncio.run(run(credentials(), app_factory=factory,
                archive=lambda report: events.append(("archive", copy.deepcopy(report))),
                publish=lambda report: events.append(("publish", copy.deepcopy(report))) or True))
        self.assertEqual(count, 1)
        self.assertEqual([event[0] for event in events], ["archive", "publish", "archive", "publish"])
        self.assertEqual(events[1][1]["reports"][1]["status"], "failed")
        self.assertEqual(events[3][1]["reports"][1]["status"], "complete")
        self.assertTrue(all(app.closed for app in apps))

    def test_missing_credentials_fail_closed(self):
        config = credentials()
        del config["MEWS_ACCESS_TOKENS"]["a"]
        with self.assertRaises(ValueError):
            list(registered_hotels(config))

    def test_wrong_enterprise_rules_do_not_run_hotel(self):
        called = []
        with patch.dict(os.environ, {}, clear=True):
            failures = asyncio.run(run(credentials(), app_factory=lambda *a, **k: called.append(k), rules_loader=lambda hotel: {"enterprise_id": "wrong"}))
        self.assertEqual(failures, 2)
        self.assertEqual(called, [])


if __name__ == "__main__":
    unittest.main()
