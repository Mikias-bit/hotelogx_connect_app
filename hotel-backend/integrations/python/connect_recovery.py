"""Durable, hotel-local daily reporting recovery; no emails or PMS writes.

GCS generation preconditions fence concurrent workers. The 65-minute lease is
longer than the reporting job's enforced 60-minute execution timeout.
"""
import copy
import json
import os
import time
import uuid
from datetime import datetime, timezone
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import requests

try:
    from services.connect_nightly import registered_hotels, generate_reports, archive_envelope
    from services.report_publisher import build_envelope, publish_envelope, ReportDeliveryError
except ImportError:
    from connect_nightly import registered_hotels, generate_reports, archive_envelope
    from report_publisher import build_envelope, publish_envelope, ReportDeliveryError

KINDS = ('housekeeping', 'vip', 'departure_bills')
LEASE_SECONDS = 3900


class LeaseLost(RuntimeError):
    pass


class GcsRecoveryStore:
    def __init__(self, bucket=None, clock=time.time):
        if bucket is None:
            from google.cloud import storage
            bucket = storage.Client().bucket(os.environ['REPORTS_GCS_BUCKET'])
        self.bucket, self.clock = bucket, clock

    def acquire(self, hotel_id, report_date):
        from google.api_core.exceptions import NotFound, PreconditionFailed
        prefix = os.getenv('REPORTS_GCS_PREFIX', 'connect-reports').strip('/')
        blob = self.bucket.blob(f'{prefix}/recovery/{hotel_id}/{report_date}.json')
        try:
            blob.reload()
            generation = int(blob.generation)
            state = json.loads(blob.download_as_text(if_generation_match=generation))
        except NotFound:
            generation, state = 0, {'hotel_id': hotel_id, 'date': report_date, 'reports': {}}
        except PreconditionFailed:
            return None
        if state.get('hotel_id') != hotel_id or state.get('date') != report_date:
            raise ValueError('Recovery state belongs to another hotel or date')
        if state.get('lease_until', 0) > self.clock():
            return None
        state.update(owner=uuid.uuid4().hex, lease_until=self.clock() + LEASE_SECONDS)
        try:
            blob.upload_from_string(json.dumps(state), content_type='application/json', if_generation_match=generation)
        except PreconditionFailed:
            return None
        return {'blob': blob, 'generation': int(blob.generation), 'state': state}

    def save(self, lease):
        from google.api_core.exceptions import PreconditionFailed
        try:
            lease['blob'].upload_from_string(json.dumps(lease['state']), content_type='application/json', if_generation_match=lease['generation'])
        except PreconditionFailed:
            raise LeaseLost('Recovery lease changed') from None
        lease['generation'] = int(lease['blob'].generation)

    def assert_owned(self, lease):
        lease['blob'].reload()
        if int(lease['blob'].generation) != lease['generation'] or lease['state']['lease_until'] <= self.clock():
            raise LeaseLost('Recovery lease expired or changed')

    def release(self, lease):
        lease['state'].update(lease_until=0, owner='')
        self.save(lease)


def receipts(credentials, hotel_id, report_date):
    response = requests.get(credentials['CONNECT_REPORTS_URL'].removesuffix('/ingest') + '/receipt',
        params={'date': report_date}, headers={'Authorization': 'Bearer ' + credentials['CONNECT_REPORTS_TOKENS'][hotel_id]},
        timeout=(10, 30), allow_redirects=False)
    if response.status_code != 200:
        raise RuntimeError('Report receipt unavailable')
    body = response.json()
    data = body.get('data', {})
    if body.get('success') is not True or data.get('engineHotelId') != hotel_id or data.get('date') != report_date:
        raise RuntimeError('Invalid report receipt')
    reports = data.get('reports')
    if not isinstance(reports, list) or len(reports) != len(KINDS) or {r.get('kind') for r in reports} != set(KINDS):
        raise RuntimeError('Incomplete report receipt')
    return {r['kind'] for r in reports if r.get('status') == 'complete'}


def log_failure(hotel_id, report_date, kind, reason, next_attempt=None):
    # Never log exception bodies, report content, guest details or credentials.
    print(json.dumps({'severity': 'ERROR', 'event': 'report_recovery', 'hotel_id': hotel_id,
                      'date': report_date, 'kind': kind, 'reason': reason, 'next_attempt_at': next_attempt}), flush=True)


def retry(entry, reason, now, slow=False):
    attempts = entry.get('attempts', 0) + 1
    delay = 21600 if slow else min(3600, 900 * 2 ** min(attempts - 1, 2))
    entry.update(attempts=attempts, reason=reason, next_attempt_at=now + delay, delivered=False)


async def run_recovery(credentials, *, app_factory, rules_loader=None, store=None,
                       archive=archive_envelope, publish=publish_envelope, receipt=receipts,
                       scheduled=True, clock=time.time):
    parsed = urlsplit(credentials.get('CONNECT_REPORTS_URL', ''))
    if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path != '/api/reports/ingest':
        raise ValueError('Invalid reporting URL')
    registry = credentials.get('CONNECT_REPORTS_HOTELS', {})
    if not isinstance(registry, dict):
        raise ValueError('Invalid reporting registry')
    store = store or GcsRecoveryStore(clock=clock)
    os.environ['MEWS_CREDENTIALS'] = json.dumps(credentials)
    os.environ['CONNECT_REPORTS_URL'] = credentials['CONNECT_REPORTS_URL']
    os.environ['CONNECT_REPORTS_TOKENS'] = json.dumps(credentials.get('CONNECT_REPORTS_TOKENS', {}))
    os.environ['MEWS_WRITE_ENABLED'] = 'false'
    failures = 0
    for hotel_id, config in registry.items():
        if not isinstance(config, dict) or not config.get('enabled'):
            continue
        app, lease, report_date = None, None, None
        try:
            # Validate each tenant independently: one broken configuration must not block others.
            list(registered_hotels({**credentials, 'CONNECT_REPORTS_HOTELS': {hotel_id: config}}))
            local = datetime.fromtimestamp(clock(), timezone.utc).astimezone(ZoneInfo(config['timezone']))
            if scheduled and local.hour < 4:
                continue
            report_date = local.date().isoformat()
            lease = store.acquire(hotel_id, report_date)
            if lease is None:
                continue
            state = lease['state']
            # Backend receipts handle deployment mid-day, manual replay and a crash
            # after Connect accepted a report but before the delivery marker was saved.
            completed = receipt(credentials, hotel_id, report_date)
            for kind in KINDS:
                entry = state['reports'].setdefault(kind, {})
                if kind in completed:
                    entry.update(delivered=True, reason=None, next_attempt_at=0)
                    store.save(lease)
                    continue
                if entry.get('next_attempt_at', 0) > clock():
                    continue
                store.assert_owned(lease)
                envelope = entry.get('envelope')
                if envelope is None:
                    try:
                        if app is None:
                            rules = dict(rules_loader(hotel_id) or {}) if rules_loader else {}
                            if rules.get('hotel_id', hotel_id) != hotel_id or rules.get('enterprise_id', config['enterpriseId']) != config['enterpriseId']:
                                raise ValueError('Hotel rules mismatch')
                            rules.update(hotel_id=hotel_id, hotel_name=config['name'], enterprise_id=config['enterpriseId'], timezone=config['timezone'])
                            rules['runtime'] = {**rules.get('runtime', {}), 'mews_write_enabled': False}
                            rules['housekeeping_rules'] = {**rules.get('housekeeping_rules', {}), 'resolve_room_names_with_resources': True}
                            os.environ['HOTEL_TIMEZONE'] = config['timezone']
                            app = app_factory('config/config.yaml', hotel_id_override=hotel_id, hotel_name_override=config['name'], hotel_rules_override=rules)
                        result = await generate_reports(app, local.date(), kinds=[kind])
                        envelope = build_envelope(result, hotel_id)
                        envelope['reports'] = [r for r in envelope['reports'] if r['kind'] == kind]
                        if len(envelope['reports']) != 1 or envelope['reports'][0]['status'] != 'complete':
                            raise RuntimeError('Generation incomplete')
                        entry.update(envelope=copy.deepcopy(envelope), archived=False, delivered=False)
                        # Save the exact run before any external delivery.
                        store.assert_owned(lease)
                        store.save(lease)
                    except LeaseLost:
                        raise
                    except Exception:
                        failures += 1
                        retry(entry, 'generation_failed', clock())
                        store.save(lease)
                        log_failure(hotel_id, report_date, kind, entry['reason'], entry['next_attempt_at'])
                        continue
                try:
                    # State corruption cannot redirect another hotel's archive into this hotel.
                    if envelope.get('hotel_id') != hotel_id or len(envelope.get('reports', [])) != 1 or envelope['reports'][0].get('date') != report_date or envelope['reports'][0].get('kind') != kind:
                        raise ValueError('Recovery snapshot mismatch')
                    store.assert_owned(lease)
                    if not entry.get('archived'):
                        archive(envelope)
                        entry['archived'] = True
                        store.save(lease)
                    store.assert_owned(lease)
                    if not publish(envelope):
                        raise RuntimeError('No upload acknowledgement')
                    entry.update(delivered=True, reason=None, next_attempt_at=0)
                    store.save(lease)
                except LeaseLost:
                    raise
                except Exception as error:
                    failures += 1
                    status = error.status if isinstance(error, ReportDeliveryError) else None
                    slow = status is not None and status != 429 and 400 <= status < 500
                    reason = f'upload_http_{status}' if status else 'upload_or_archive_failed'
                    retry(entry, reason, clock(), slow=slow)
                    store.save(lease)
                    log_failure(hotel_id, report_date, kind, reason, entry['next_attempt_at'])
        except Exception:
            failures += 1
            log_failure(hotel_id if isinstance(hotel_id, str) and hotel_id.isascii() and len(hotel_id) <= 120 else 'invalid', report_date, None, 'configuration_receipt_or_lease_failed')
        finally:
            if app is not None:
                try:
                    await app.close()
                except Exception:
                    failures += 1
            if lease is not None:
                try:
                    store.release(lease)
                except Exception:
                    failures += 1
                    log_failure(hotel_id, report_date, None, 'lease_release_failed')
    return failures
