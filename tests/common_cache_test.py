import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock, patch

import requests

with patch('requests.get') as request:
    version_file = Path(__file__).resolve().parents[1] / 'cache' / 'data_version.txt'
    request.return_value.content = version_file.read_bytes() if version_file.exists() else b'test version'
    from Arknights.addons.contrib import common_cache
from penguin_stats import arkplanner


class CommonCacheTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.cache = Path(temporary.name)
        cache_patch = patch.object(common_cache.app, 'cache_path', self.cache)
        inventory_patch = patch.object(common_cache, 'inventory_cache_file', self.cache / 'inventory.json')
        penguin_patch = patch.object(arkplanner, 'cache_path', self.cache / 'penguin_cache.json')
        cache_patch.start()
        inventory_patch.start()
        penguin_patch.start()
        self.addCleanup(cache_patch.stop)
        self.addCleanup(inventory_patch.stop)
        self.addCleanup(penguin_patch.stop)
        self.addCleanup(arkplanner.load_cache.cache_clear)
        self.addCleanup(arkplanner.get_all_materials.cache_clear)
        self.addCleanup(arkplanner.get_main_stage_map.cache_clear)

    def test_version_network_failure_preserves_existing_cache(self):
        version = self.cache / 'data_version.txt'
        table = self.cache / 'stage_table_gd_cache.json'
        version.write_bytes(b'old version')
        table.write_text('{}')
        with patch.object(common_cache.requests, 'get', side_effect=requests.ConnectionError('offline')):
            common_cache.check_game_data_version()
        self.assertEqual(version.read_bytes(), b'old version')
        self.assertTrue(table.exists())

    def test_version_http_error_does_not_replace_or_purge_cache(self):
        version = self.cache / 'data_version.txt'
        version.write_bytes(b'old version')
        table = self.cache / 'stage_table_gd_cache.json'
        table.write_text('{}')
        response = MagicMock(content=b'Bad Gateway')
        response.raise_for_status.side_effect = requests.HTTPError('502')
        with patch.object(common_cache.requests, 'get', return_value=response) as get:
            common_cache.check_game_data_version()
        self.assertEqual(version.read_bytes(), b'old version')
        self.assertTrue(table.exists())
        get.assert_called_once_with(f'{common_cache.game_data_url}/data_version.txt', timeout=15)

    def test_first_version_network_failure_is_reported(self):
        failure = requests.ConnectionError('offline')
        with patch.object(common_cache.requests, 'get', side_effect=failure):
            with self.assertRaises(requests.ConnectionError) as result:
                common_cache.check_game_data_version()
        self.assertIs(result.exception, failure)

    def test_changed_version_invalidates_game_data_and_penguin_caches(self):
        (self.cache / 'data_version.txt').write_bytes(b'old version')
        table = self.cache / 'stage_table_gd_cache.json'
        table.write_text('{}')
        other = self.cache / 'inventory.json'
        other.write_text('{}')
        arkplanner.cache_path.write_text(json.dumps({
            'game_data_version': 'old version',
            'items': [{'itemId': 'old', 'itemType': 'MATERIAL', 'rarity': 1}],
            'stages': [{'stageId': 'old', 'stageType': 'MAIN'}],
        }))
        arkplanner.get_all_materials()
        arkplanner.get_main_stage_map()
        response = MagicMock(content=b'new version')
        with patch.object(common_cache.requests, 'get', return_value=response):
            common_cache.check_game_data_version()
        self.assertFalse(table.exists())
        self.assertFalse(arkplanner.cache_path.exists())
        for cached in (arkplanner.load_cache, arkplanner.get_all_materials, arkplanner.get_main_stage_map):
            self.assertEqual(cached.cache_info().currsize, 0)
        self.assertTrue(other.exists())
        self.assertEqual((self.cache / 'data_version.txt').read_bytes(), b'new version')

    def test_legacy_penguin_cache_refreshes_without_another_version_change(self):
        (self.cache / 'data_version.txt').write_text('current version')
        arkplanner.cache_path.write_text(json.dumps({'items': [], 'stages': []}))
        with patch.object(arkplanner, 'get_all_items_from_api', return_value=[{'itemId': '31103'}]), \
                patch.object(arkplanner, 'get_all_stages_from_api', return_value=[]):
            self.assertIn('31103', arkplanner.get_all_items_map())
        self.assertEqual(json.loads(arkplanner.cache_path.read_text())['game_data_version'], 'current version')

    def test_current_penguin_cache_is_reused(self):
        (self.cache / 'data_version.txt').write_text('current version')
        cached = {'game_data_version': 'current version', 'items': [], 'stages': []}
        arkplanner.cache_path.write_text(json.dumps(cached))
        with patch.object(arkplanner, 'get_all_items_from_api') as request:
            self.assertEqual(arkplanner.load_cache(), cached)
        request.assert_not_called()

    def test_failed_penguin_refresh_preserves_file_and_retries(self):
        (self.cache / 'data_version.txt').write_text('new version')
        original = json.dumps({'game_data_version': 'old version', 'items': [], 'stages': []})
        arkplanner.cache_path.write_text(original)
        with patch.object(arkplanner, 'get_all_items_from_api', side_effect=requests.ConnectionError('offline')) as request:
            for _ in range(2):
                with self.assertRaises(requests.ConnectionError):
                    arkplanner.load_cache()
        self.assertEqual(request.call_count, 2)
        self.assertEqual(arkplanner.cache_path.read_text(), original)

    def test_inventory_refresh_uses_requested_cache_key(self):
        helper = MagicMock()
        helper.addon.return_value.get_inventory_items.return_value = {'chip1': 3}
        result = common_cache.load_inventory(helper, cache_key='%Y-%m-%d')
        self.assertEqual(result['cacheTime'], datetime.now().strftime('%Y-%m-%d'))
        common_cache.load_inventory(helper, cache_key='%Y-%m-%d')
        helper.addon.return_value.get_inventory_items.assert_called_once()

    def test_inventory_cache_without_timestamp_is_refreshed(self):
        common_cache.inventory_cache_file.write_text(json.dumps({'chip1': 3}))
        helper = MagicMock()
        helper.addon.return_value.get_inventory_items.return_value = {'chip1': 8}
        self.assertEqual(common_cache.load_inventory(helper)['chip1'], 8)

    def test_inventory_retries_merge_valid_quantities(self):
        helper = MagicMock()
        helper.addon.return_value.get_inventory_items.side_effect = [
            {'chip1': 3, 'chip2': None}, {'chip1': None, 'chip2': 8},
        ]
        result = common_cache.update_inventory(helper)
        self.assertEqual((result['chip1'], result['chip2']), (3, 8))
        self.assertEqual(helper.addon.return_value.get_inventory_items.call_count, 2)


if __name__ == '__main__':
    unittest.main()
