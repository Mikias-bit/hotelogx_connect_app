import asyncio
import copy
import io
import os
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timezone
from unittest.mock import patch

from connect_recovery import run_recovery, GcsRecoveryStore, LeaseLost, receipts
from report_publisher import ReportDeliveryError
from test_connect_nightly import credentials


class MemoryStore:
    def __init__(self):
        self.states, self.locked = {}, set()

    def acquire(self, hotel, day):
        key = (hotel, day)
        if key in self.locked:
            return None
        self.locked.add(key)
        return {'key': key, 'state': copy.deepcopy(self.states.get(key, {'hotel_id': hotel, 'date': day, 'reports': {}}))}

    def save(self, lease):
        self.states[lease['key']] = copy.deepcopy(lease['state'])

    def assert_owned(self, lease):
        if lease['key'] not in self.locked:
            raise LeaseLost('lost')

    def release(self, lease):
        self.save(lease)
        self.locked.remove(lease['key'])


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 29, 3, 0, tzinfo=timezone.utc).timestamp()
        self.config = credentials()
        del self.config['CONNECT_REPORTS_HOTELS']['b']
        self.store, self.archives, self.sent, self.generated, self.done = MemoryStore(), [], [], [], set()
        self.fail_generation = set()
        owner = self

        class App:
            def __init__(self, path, **kwargs):
                self.hotel = kwargs['hotel_id_override']
                assert kwargs['hotel_rules_override']['runtime']['mews_write_enabled'] is False

            async def report(self, kind, key, day):
                owner.generated.append((self.hotel, kind, str(day)))
                if kind in owner.fail_generation:
                    raise RuntimeError('private guest and token details')
                return {'date': str(day), key: []}

            async def run_housekeeping_report(self, day):
                return await self.report('housekeeping', 'tasks', day)

            async def run_vip_report(self, day):
                return await self.report('vip', 'vips', day)

            async def run_departure_bills_check(self, day):
                return await self.report('departure_bills', 'bills', day)

            async def close(self):
                pass

        self.factory = App

    def publish(self, envelope):
        self.sent.append(copy.deepcopy(envelope))
        self.done.add((envelope['hotel_id'], envelope['reports'][0]['kind']))
        return True

    def run_job(self, **overrides):
        options = dict(app_factory=self.factory, store=self.store, archive=lambda e: self.archives.append(copy.deepcopy(e)),
            publish=self.publish, receipt=lambda c, h, d: {kind for hotel, kind in self.done if hotel == h}, clock=lambda: self.now)
        options.update(overrides)
        with patch.dict(os.environ, {}, clear=True), redirect_stdout(io.StringIO()) as output:
            result = asyncio.run(run_recovery(self.config, **options))
        self.assertNotIn('private guest', output.getvalue())
        return result

    def test_completed_reports_skip_all_future_ticks_and_catch_up_after_missed_window(self):
        self.now += 6 * 3600
        self.assertEqual(self.run_job(), 0)
        self.assertEqual(len(self.generated), 3)
        self.assertEqual(len(self.sent), 3)
        self.now += 900
        self.assertEqual(self.run_job(), 0)
        self.assertEqual(len(self.generated), 3)
        self.assertTrue(all(len(e['reports']) == 1 for e in self.sent))

    def test_upload_retries_exact_archive_without_regenerating_and_isolates_bad_kind(self):
        def rejecting(envelope):
            if envelope['reports'][0]['kind'] == 'housekeeping':
                self.sent.append(copy.deepcopy(envelope))
                raise ReportDeliveryError('bad report', 400)
            return self.publish(envelope)
        self.assertEqual(self.run_job(publish=rejecting), 1)
        first = self.sent[0]
        self.assertEqual(len(self.done), 2)
        self.now += 900
        self.run_job()
        self.assertEqual(len(self.sent), 3, 'validation error waits six hours')
        self.now += 6 * 3600
        self.assertEqual(self.run_job(), 0)
        self.assertEqual(self.sent[-1], first)
        self.assertEqual(len(self.generated), 3)
        self.assertEqual(len(self.archives), 3)

    def test_generation_failure_retries_only_missing_report_and_never_publishes_all_clear(self):
        self.fail_generation.add('vip')
        self.assertEqual(self.run_job(), 1)
        self.assertEqual(len(self.sent), 2)
        self.now += 900
        self.fail_generation.clear()
        self.assertEqual(self.run_job(), 0)
        self.assertEqual(len(self.generated), 4)
        self.assertEqual(self.generated[-1][1], 'vip')
        self.assertEqual(len(self.done), 3)

    def test_receipt_recovers_acceptance_with_lost_response(self):
        def lost_reply(envelope):
            self.publish(envelope)
            raise RuntimeError('network disconnected')
        self.assertEqual(self.run_job(publish=lost_reply), 3)
        self.now += 900
        self.assertEqual(self.run_job(), 0)
        self.assertEqual(len(self.sent), 3)
        self.assertEqual(len(self.generated), 3)

    def test_archive_failure_blocks_send_and_recovers_saved_snapshot(self):
        def broken_archive(envelope):
            raise RuntimeError('storage unavailable')
        self.assertEqual(self.run_job(archive=broken_archive), 3)
        self.assertEqual(len(self.sent), 0)
        original = copy.deepcopy(self.store.states)
        self.now += 900
        self.assertEqual(self.run_job(), 0)
        self.assertEqual(len(self.generated), 3)
        for envelope in self.sent:
            self.assertEqual(envelope, original[('a', '2026-12-29')]['reports'][envelope['reports'][0]['kind']]['envelope'])

    def test_receipt_outage_and_busy_lease_do_not_generate(self):
        def broken(*args):
            raise RuntimeError('unavailable')
        self.assertEqual(self.run_job(receipt=broken), 1)
        self.assertEqual(self.generated, [])
        self.store.locked.add(('a', '2026-12-29'))
        self.assertEqual(self.run_job(), 0)
        self.assertEqual(self.generated, [])

    def test_hotel_and_date_isolation_and_invalid_hotel_does_not_block_others(self):
        self.config = credentials()
        self.config['CONNECT_REPORTS_HOTELS']['a']['timezone'] = 'Invalid/Timezone'
        self.assertEqual(self.run_job(), 1)
        self.assertEqual({row[0] for row in self.generated}, {'b'})
        self.now += 86400
        self.done.clear()
        self.assertEqual(self.run_job(), 1)
        self.assertEqual({key[1] for key in self.store.states}, {'2026-12-29', '2026-12-30'})

    def test_before_four_and_quarter_hour_timezone(self):
        self.now = datetime(2026, 12, 28, 22, 14, tzinfo=timezone.utc).timestamp()
        self.config['CONNECT_REPORTS_HOTELS']['a']['timezone'] = 'Asia/Kathmandu'
        self.run_job()
        self.assertEqual(self.generated, [])
        self.now += 60
        self.run_job()
        self.assertEqual(len(self.generated), 3)
        self.assertEqual(self.generated[0][2], '2026-12-29')

    def test_transient_backoff_is_bounded_and_pending_data_is_not_changed(self):
        def failing(envelope):
            self.sent.append(copy.deepcopy(envelope))
            raise RuntimeError('network')
        for delay in [900, 1800, 3600, 3600]:
            self.run_job(publish=failing)
            entry = self.store.states[('a', '2026-12-29')]['reports']['housekeeping']
            self.assertEqual(entry['next_attempt_at'], self.now + delay)
            self.now += delay
        self.assertEqual(len(self.generated), 3)
        self.assertEqual(self.sent[0], self.sent[3])


class GcsLeaseTests(unittest.TestCase):
    def test_generation_preconditions_fence_overlapping_and_expired_workers(self):
        from google.api_core.exceptions import NotFound, PreconditionFailed
        records, clock = {}, [0]

        class Blob:
            def __init__(self, name):
                self.name, self.generation = name, None

            def reload(self):
                if self.name not in records:
                    raise NotFound('missing')
                self.generation = records[self.name][0]

            def download_as_text(self, if_generation_match):
                generation, value = records[self.name]
                if generation != if_generation_match:
                    raise PreconditionFailed('changed')
                return value

            def upload_from_string(self, value, content_type, if_generation_match):
                generation = records.get(self.name, (0, None))[0]
                if generation != if_generation_match:
                    raise PreconditionFailed('changed')
                self.generation = generation + 1
                records[self.name] = (self.generation, value)

        bucket = type('Bucket', (), {'blob': lambda self, name: Blob(name)})()
        store = GcsRecoveryStore(bucket, clock=lambda: clock[0])
        first = store.acquire('a', '2026-12-29')
        self.assertIsNone(store.acquire('a', '2026-12-29'))
        self.assertIsNotNone(store.acquire('b', '2026-12-29'))
        clock[0] += 3901
        second = store.acquire('a', '2026-12-29')
        self.assertIsNotNone(second)
        with self.assertRaises(LeaseLost):
            store.assert_owned(first)
        with self.assertRaises(LeaseLost):
            store.save(first)
        store.release(second)
        self.assertIsNotNone(store.acquire('a', '2026-12-29'))


if __name__ == '__main__':
    unittest.main()
