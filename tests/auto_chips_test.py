import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock, call, patch


with patch('requests.get') as request:
    version_file = Path(__file__).resolve().parents[1] / 'cache' / 'data_version.txt'
    request.return_value.content = version_file.read_bytes() if version_file.exists() else b'test version'
    from Arknights.addons.contrib import common_cache
    from Arknights.addons.contrib.only720 import auto_chips


class AutoChipsTest(unittest.TestCase):
    def setUp(self):
        self.addon = object.__new__(auto_chips.AutoChips)
        self.addon.helper = MagicMock()
        self.addon.logger = MagicMock()
        self.addon.addon = MagicMock()
        self.items = [
            {'itemId': 'chip1', 'itemType': 'CHIP', 'name': '先锋芯片'},
            {'itemId': 'chip2', 'itemType': 'CHIP', 'name': '近卫芯片'},
            {'itemId': 'material', 'itemType': 'MATERIAL', 'name': '材料'},
        ]
        item_patch = patch.object(auto_chips.arkplanner, 'get_all_items', return_value=self.items)
        item_patch.start()
        self.addCleanup(item_patch.stop)

    def test_unknown_cached_quantity_is_refreshed_before_sorting(self):
        scan = self.addon.helper.addon.return_value.get_inventory_items
        scan.return_value = {'chip1': 3, 'chip2': 8, 'material': None}
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / 'inventory.json'
            cache.write_text(json.dumps({
                'chip1': None, 'chip2': 8,
                'cacheTime': datetime.now().strftime(auto_chips.cache_key),
            }))
            with patch.object(common_cache, 'inventory_cache_file', cache):
                chips = self.addon.load_chips()

        self.assertEqual([chip['count'] for chip in chips], [3, 8])
        scan.assert_called_once()
        self.assertNotIn('count', self.items[0])

    def test_unrecognized_quantity_is_skipped_after_refresh(self):
        scan = self.addon.helper.addon.return_value.get_inventory_items
        scan.return_value = {'chip1': None, 'chip2': 8}
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / 'inventory.json'
            with patch.object(common_cache, 'inventory_cache_file', cache):
                chips = self.addon.load_chips(True)
                self.assertIsNone(json.loads(cache.read_text())['chip1'])
                self.assertEqual(scan.call_count, 3)

                scan.return_value = {'chip1': 3, 'chip2': 8}
                refreshed_chips = self.addon.load_chips()
                self.assertEqual(scan.call_count, 4)

        self.assertEqual([chip['itemId'] for chip in chips], ['chip2'])
        self.assertEqual([chip['count'] for chip in refreshed_chips], [3, 8])

    def test_run_skips_chip_when_forced_refresh_cannot_read_quantity(self):
        self.items[0]['itemId'] = '3222'
        self.items[0]['name'] = '近卫芯片组'
        scan = self.addon.helper.addon.return_value.get_inventory_items
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / 'inventory.json'
            with patch.object(common_cache, 'inventory_cache_file', cache), patch.object(
                auto_chips, 'filter_today_chips', side_effect=lambda chips: chips
            ):
                scan.return_value = {'3222': 3, 'chip2': 8}
                self.addon.load_chips(True)
                scan.reset_mock()

                scan.return_value = {'3222': None, 'chip2': 8}
                self.addon.run()

                self.assertEqual(scan.call_count, 3)
                self.assertIsNone(json.loads(cache.read_text())['3222'])
                self.addon.addon.assert_not_called()

    def test_missing_chip_page_rechecks_cache_and_skips_combat(self):
        scan = self.addon.helper.addon.return_value.get_inventory_items
        scan.return_value = {'material': 12}
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / 'inventory.json'
            original = json.dumps({'material': 99, 'cacheTime': datetime.now().strftime(auto_chips.cache_key)})
            cache.write_text(original)
            with patch.object(common_cache, 'inventory_cache_file', cache):
                self.assertEqual(self.addon.load_chips(), [])
                scan.assert_called_once()
                self.assertEqual(cache.read_text(), original)

    def test_missing_chip_is_zero_and_materials_are_ignored(self):
        with patch.object(auto_chips, 'load_inventory', return_value={'chip2': 8, 'material': None}) as load:
            chips = self.addon.load_chips()
        self.assertEqual([chip['count'] for chip in chips], [0, 8])
        load.assert_called_once()

    def test_no_available_chips_does_not_start_combat(self):
        with patch.object(self.addon, 'load_chips', return_value=[]):
            self.addon.run()
        self.addon.addon.assert_not_called()

    def test_refreshed_inventory_does_not_farm_sufficient_chips(self):
        with patch.object(self.addon, 'load_chips', side_effect=[
            [{'count': 2}], [{'count': 8}],
        ]), patch.object(auto_chips, 'filter_today_chips', side_effect=lambda chips: chips):
            self.addon.run()
        self.addon.addon.assert_not_called()

    def test_empty_refresh_does_not_start_combat(self):
        with patch.object(self.addon, 'load_chips', side_effect=[[{'count': 2}], []]), \
                patch.object(auto_chips, 'filter_today_chips', side_effect=lambda chips: chips):
            self.addon.run()
        self.addon.addon.assert_not_called()

    def test_low_known_inventory_still_farms_and_refreshes(self):
        chip = {'itemId': 'chip1', 'name': '先锋芯片', 'count': 2}
        navigator = self.addon.addon.return_value
        navigator.navigate_and_combat.return_value = ('PR-C-1', 990)
        with patch.object(self.addon, 'load_chips', return_value=[chip]) as load, \
                patch.object(auto_chips, 'filter_today_chips', side_effect=lambda chips: chips), \
                patch.object(auto_chips, 'get_item_stage_map', return_value={'chip1': ['PR-C-1']}):
            self.addon.run()
        navigator.navigate_and_combat.assert_called_once_with('PR-C-1', 1000)
        self.assertEqual(load.call_args_list, [call(), call(True), call(True)])


if __name__ == '__main__':
    unittest.main()
