import importlib.util
import os
import unittest
from datetime import date
from pathlib import Path

engine_root = Path(os.environ['HOTELOGX_ENGINE_ROOT']) if os.environ.get('HOTELOGX_ENGINE_ROOT') else Path(__file__).resolve().parents[3].parent / 'hotelogx_app'
spec = importlib.util.spec_from_file_location('report_rules_housekeeping', engine_root / 'engine/housekeeping.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ReportingRuleSupportTests(unittest.TestCase):
    def generate(self, *, cleaning=0, linen=3, notes='', dnd=True, arrival='2026-12-27T15:00:00Z', departures=None):
        guest = {'customer_id': 'guest', 'customer_name': 'Test guest', 'assigned_room': '101', 'assigned_resource_id': 'room-id', 'checkin_date': arrival, 'notes': notes}
        return module.generate_housekeeping_list(arrivals=[], guest_inhouse=[guest] if departures is None else [], stayovers=[guest], departures=departures or [],
            config={'housekeeping_rules': {'linen_change_interval_days': linen, 'stayover_clean_interval_days': cleaning, 'honor_do_not_disturb': dnd}, 'checkout_time': {'standard_checkout_hour': 11}, 'timezone': 'Europe/Brussels'}, target_date=date(2026, 12, 29))

    def test_existing_default_preserved_and_regular_cleaning_configurable(self):
        self.assertEqual(self.generate()[0]['task'], 'stayover_no_cleaning')
        self.assertEqual(self.generate(cleaning=1)[0]['task'], 'stayover_clean')
        self.assertEqual(self.generate(cleaning=2)[0]['task'], 'stayover_clean')
        self.assertEqual(self.generate(cleaning=3)[0]['task'], 'stayover_no_cleaning')

    def test_linen_takes_precedence_and_dnd_is_honored(self):
        tasks = self.generate(cleaning=1, arrival='2026-12-26T15:00:00Z')
        self.assertEqual([task['task'] for task in tasks], ['linen_change'])
        self.assertEqual(self.generate(cleaning=1, notes='Do not disturb'), [])
        self.assertEqual(self.generate(cleaning=1, notes='Do not disturb', dnd=False)[0]['task'], 'stayover_clean')

    def test_checkout_hour_uses_hotel_timezone_and_minutes(self):
        departure = {'customer_id': 'guest', 'customer_name': 'Test', 'assigned_room': '101', 'checkout_time': '2026-12-29T10:30:00Z'}
        self.assertEqual(self.generate(departures=[departure])[0]['task'], 'late_checkout')
        departure['checkout_time'] = '2026-12-29T10:00:00Z'
        self.assertEqual(self.generate(departures=[departure])[0]['task'], 'departure_clean_required')


if __name__ == '__main__':
    unittest.main()
