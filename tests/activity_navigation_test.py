import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import requests

with patch('requests.get') as request:
    version_file = Path(__file__).resolve().parents[1] / 'cache' / 'data_version.txt'
    request.return_value.content = version_file.read_bytes() if version_file.exists() else b'test version'
    from Arknights.addons.contrib import activity


class ActivityNavigationTest(unittest.TestCase):
    def make_addon(self):
        addon = object.__new__(activity.ActivityAddOn)
        addon.logger = MagicMock()
        addon.addon = MagicMock()
        addon.try_detect_and_enter_zone = MagicMock(return_value=[100, 200])
        addon.try_find_and_tap_stage_by_ocr = MagicMock()
        return addon

    def test_missing_drop_or_unavailable_penguin_data_does_not_block_navigation(self):
        stage = {
            'code': 'YW-8', 'name': '鳞的记忆', 'stageType': 'ACTIVITY',
            'zoneId': 'act52side_zone1',
            'stageDropInfo': {'displayDetailRewards': [
                {'id': '31103', 'type': 'MATERIAL', 'dropType': 'NORMAL'},
            ]},
        }
        for failure in (None, requests.ConnectionError('offline')):
            with self.subTest(failure=failure):
                addon = self.make_addon()
                with patch.object(activity, 'get_stage', return_value=(stage, ['YW-8'])), \
                        patch.object(activity, 'has_success_detect', return_value=True), \
                        patch.object(activity.arkplanner, 'get_all_items_map', return_value={}, side_effect=failure):
                    addon.run('YW-8')
                addon.try_find_and_tap_stage_by_ocr.assert_called_once_with(
                    'act52side_zone1', 'YW-8', ['YW-8'], [100, 200],
                )

    def test_navigation_failure_is_propagated_without_maa_fallback(self):
        addon = self.make_addon()
        failure = RuntimeError('cannot find activity')
        with patch.object(addon, '_run', side_effect=failure), \
                patch('Arknights.addons.contrib.maa.maa_cli.maa_fight') as fight:
            with self.assertRaises(RuntimeError) as result:
                addon.run('YW-8')
        self.assertIs(result.exception, failure)
        fight.assert_not_called()


if __name__ == '__main__':
    unittest.main()
