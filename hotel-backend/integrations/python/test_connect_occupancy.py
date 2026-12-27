import unittest
from datetime import datetime, timezone
try:
    from services.connect_occupancy import day_window, count_stays, fetch_all, collect_counts, run
except ImportError:
    from connect_occupancy import day_window, count_stays, fetch_all, collect_counts, run

NOW = datetime(2026, 12, 27, 21, 0, tzinfo=timezone.utc)
CONFIG = {"enterpriseId": "enterprise", "timezone": "Europe/Brussels", "enabled": True}


def reservation(ident, state="Confirmed", **fields):
    return {"Id": ident, "EnterpriseId": "enterprise", "ServiceId": "stay", "RequestedResourceCategoryId": "room",
            "State": state, "ScheduledStartUtc": "2026-12-27T14:00:00Z", "ScheduledEndUtc": "2026-12-27T10:00:00Z", **fields}


def count(rows, kind):
    return count_stays(rows, kind=kind, date="2026-12-27", zone="Europe/Brussels",
                       enterprise_id="enterprise", service_ids={"stay"}, category_ids={"room"})


class CountsTest(unittest.TestCase):
    def test_status_changes_not_the_clock_clear_expected_movements(self):
        rows = [reservation("due"), reservation("in", "Started"), reservation("out", "Processed"), reservation("cancel", "Canceled")]
        self.assertEqual(count(rows, "arrivals"), 1)
        self.assertEqual(count(rows, "departures"), 1)
        self.assertEqual(count(rows, "inHouse"), 1)
        rows[0]["State"] = "Started"
        self.assertEqual(count(rows, "arrivals"), 0)
        self.assertEqual(count(rows, "inHouse"), 2)
        rows[0]["State"] = rows[1]["State"] = "Processed"
        self.assertEqual(count(rows, "departures"), 0)
        self.assertEqual(count(rows, "inHouse"), 0)

    def test_dedup_long_stays_and_non_stay_categories(self):
        stay = reservation("long", "Started", ScheduledStartUtc="2026-10-01T14:00:00Z", ScheduledEndUtc="2027-01-01T10:00:00Z")
        self.assertEqual(count([stay, stay], "inHouse"), 1)
        self.assertEqual(count([stay], "departures"), 0)
        self.assertEqual(count([reservation("parking", ServiceId="parking")], "arrivals"), 0)
        self.assertEqual(count([reservation("parking", RequestedResourceCategoryId="parking")], "arrivals"), 0)
        with self.assertRaises(ValueError):
            count([reservation("other", EnterpriseId="other")], "arrivals")

    def test_in_house_excludes_historical_and_future_stays_but_keeps_todays_late_checkout(self):
        old = reservation("old", "Started", ScheduledStartUtc="2026-10-01T14:00:00Z", ScheduledEndUtc="2026-10-02T10:00:00Z")
        future = reservation("future", "Started", ScheduledStartUtc="2026-12-28T14:00:00Z", ScheduledEndUtc="2026-12-30T10:00:00Z")
        due = reservation("today", "Started", ScheduledStartUtc="2026-12-25T14:00:00Z")
        self.assertEqual(count([old, future, due], "inHouse"), 1)
        due["ActualEndUtc"] = "2026-12-27T15:00:00Z"
        self.assertEqual(count([old, future, due], "inHouse"), 0)

    def test_in_house_uses_hotel_midnight_and_actual_early_checkin(self):
        overnight = reservation("overnight", "Started", ScheduledStartUtc="2026-12-25T14:00:00Z", ScheduledEndUtc="2026-12-26T23:30:00Z")
        early = reservation("early", "Started", ScheduledStartUtc="2026-12-28T14:00:00Z", ActualStartUtc="2026-12-27T20:00:00Z", ScheduledEndUtc="2026-12-30T10:00:00Z")
        self.assertEqual(count([overnight, early], "inHouse"), 2)
        with self.assertRaises(ValueError):
            count([reservation("invalid", "Started", ScheduledEndUtc=None)], "inHouse")

    def test_local_day_dst_and_actual_timestamps(self):
        _, window = day_window(datetime(2026, 3, 29, 12, tzinfo=timezone.utc), CONFIG["timezone"])
        parse = lambda value: datetime.fromisoformat(value.replace("Z", "+00:00"))
        self.assertEqual((parse(window["EndUtc"]) - parse(window["StartUtc"])).total_seconds(), 23 * 3600)
        self.assertEqual(count([reservation("late", ScheduledStartUtc="2026-12-26T23:30:00Z")], "arrivals"), 1)
        self.assertEqual(count([reservation("checked", ActualStartUtc="2026-12-27T13:00:00Z")], "arrivals"), 0)
        self.assertEqual(count([reservation("out", "Started", ActualEndUtc="2026-12-27T10:00:00Z")], "inHouse"), 0)


class AsyncTests(unittest.IsolatedAsyncioTestCase):
    async def test_pagination_completes_and_repeated_cursor_fails(self):
        class Client:
            async def post(self, endpoint, payload):
                return {"Reservations": [2]} if payload["Limitation"].get("Cursor") else {"Reservations": [1], "Cursor": "next"}
        self.assertEqual(await fetch_all(Client(), "endpoint", "Reservations", {}), [1, 2])
        class Broken:
            async def post(self, endpoint, payload):
                return {"Reservations": [1], "Cursor": "repeated"}
        with self.assertRaises(ValueError):
            await fetch_all(Broken(), "endpoint", "Reservations", {})

    async def test_collection_scopes_queries_and_filters_checked_in_stays_to_today(self):
        calls = []
        class Client:
            async def post(self, endpoint, payload):
                calls.append((endpoint, payload))
                if endpoint == "services/getAll":
                    return {"Services": [{"Id": "stay", "EnterpriseId": "enterprise", "IsActive": True}]}
                if endpoint == "resourceCategories/getAll":
                    assert payload["ServiceIds"] == ["stay"]
                    return {"ResourceCategories": [{"Id": "room", "ServiceId": "stay", "EnterpriseId": "enterprise", "Type": "Room", "IsActive": True}]}
                return {"Reservations": [reservation("a"), reservation("b", "Started"), reservation("historical", "Started", ScheduledEndUtc="2020-01-01T10:00:00Z")]}
        self.assertEqual(await collect_counts(Client(), CONFIG, NOW), {"arrivals": 1, "departures": 1, "inHouse": 1})
        self.assertEqual(calls[-1][1]["States"], ["Started"])
        self.assertNotIn("CollidingUtc", calls[-1][1])
        self.assertEqual(calls[-1][1]["ServiceIds"], ["stay"])

    async def test_failed_fetch_publishes_failure_not_zero_or_guest_list(self):
        published, archived = [], []
        class Broken:
            def __init__(self, **kwargs):
                self.options = kwargs
                assert kwargs["write_enabled"] is False
            async def post(self, *args):
                raise RuntimeError("provider failure")
            async def close(self):
                pass
        credentials = {"MEWS_BASE_URL": "https://example", "MEWS_CLIENT_TOKEN": "client", "MEWS_ACCESS_TOKENS": {"HotelA": "access"},
                       "CONNECT_REPORTS_TOKENS": {"HotelA": "upload"}, "CONNECT_REPORTS_HOTELS": {"HotelA": CONFIG}}
        def publish(envelope, **kwargs):
            published.append(envelope)
            return True
        self.assertEqual(await run(credentials, client_factory=Broken, publish=publish, archive=archived.append, now=NOW), 1)
        self.assertEqual(published[0]["reports"], [{"kind": "occupancy", "date": "2026-12-27", "status": "failed", "rows": []}])
        self.assertEqual(archived, published)


if __name__ == "__main__":
    unittest.main()
