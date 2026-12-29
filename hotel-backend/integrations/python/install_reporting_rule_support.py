"""Add configurable stayover cleaning to the existing engine without changing defaults."""
import argparse
from pathlib import Path


def install(root):
    root = Path(root).resolve()
    path = root / 'engine/housekeeping.py'
    source = path.read_text(encoding='utf-8')
    if 'stayover_clean_interval_days' not in source:
        if '    linen_interval = hk_rules["linen_change_interval_days"]' not in source:
            raise RuntimeError('Cannot locate housekeeping interval rules')
        source = source.replace('from typing import List, Dict', 'from typing import List, Dict\nfrom zoneinfo import ZoneInfo')
        source = source.replace('    config: Dict\n):\n    today = date.today()', '    config: Dict,\n    target_date: date = None,\n):\n    today = target_date or date.today()')
        source = source.replace('    linen_interval = hk_rules["linen_change_interval_days"]',
            '    linen_interval = hk_rules["linen_change_interval_days"]\n    cleaning_interval = hk_rules.get("stayover_clean_interval_days", 0)\n    hotel_zone = ZoneInfo(config.get("timezone", "UTC"))\n    if not isinstance(linen_interval, int) or linen_interval < 1 or not isinstance(cleaning_interval, int) or cleaning_interval < 0:\n        raise ValueError("Invalid housekeeping intervals")')
        needle = '''            else:
                housekeeping_list.append({
                    "task": "stayover_no_cleaning",'''
        if needle not in source:
            raise RuntimeError('Cannot locate stayover cleaning branch')
        source = source.replace(needle, '''            elif cleaning_interval and days_since_checkin is not None and days_since_checkin > 0 and days_since_checkin % cleaning_interval == 0:
                housekeeping_list.append({
                    "task": "stayover_clean",
                    "room": room,
                    "raw_room_id": raw_room_id(guest),
                    "guest_name": guest_name
                })
            else:
                housekeeping_list.append({
                    "task": "stayover_no_cleaning",''', 1)
        source = source.replace('        if checkout_dt and checkout_dt.hour > standard_checkout_hour:',
            '        if checkout_dt and checkout_dt.tzinfo is not None:\n            checkout_dt = checkout_dt.astimezone(hotel_zone)\n        if checkout_dt and (checkout_dt.hour, checkout_dt.minute) > (standard_checkout_hour, 0):')
        path.write_text(source, encoding='utf-8')
    path = root / 'main.py'
    source = path.read_text(encoding='utf-8')
    needle = '''                      "checkout_time": self.hotel_rules.get("checkout_time", {}),
                      "rooms": list(self.hotel_rules.get("rooms") or []) + dynamic_rooms
                  }
              )'''
    replacement = '''                      "checkout_time": self.hotel_rules.get("checkout_time", {}),
                      "timezone": self.hotel_timezone,
                      "rooms": list(self.hotel_rules.get("rooms") or []) + dynamic_rooms
                  },
                target_date=target_date,
              )'''
    if needle in source:
        path.write_text(source.replace(needle, replacement, 1), encoding='utf-8')
    elif replacement not in source:
        raise RuntimeError('Cannot locate the housekeeping rule call in main.py')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--engine-root', required=True)
    install(parser.parse_args().engine_root)
    print('Installed stayover cleaning interval and hotel-local checkout support; no reports executed.')
