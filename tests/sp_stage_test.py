import unittest
from pathlib import Path
from unittest.mock import patch

with patch('requests.get') as request:
    version_file = Path(__file__).resolve().parents[1] / 'cache' / 'data_version.txt'
    request.return_value.content = version_file.read_bytes() if version_file.exists() else b'test version'
    from Arknights.addons.contrib.start_sp_stage import StartSpStageAddon


class StartSpStageTest(unittest.TestCase):
    def make_addon(self):
        return object.__new__(StartSpStageAddon)

    def test_query_only_uses_stage_table_without_starting_maa(self):
        addon = self.make_addon()
        stage_code_map = {'15-9': {'code': '15-9'}}

        with patch(
            'Arknights.addons.contrib.start_sp_stage.get_stage_map',
            return_value=(stage_code_map, {}),
        ), patch(
            'Arknights.addons.contrib.maa.maa_cli.maa_fight'
        ) as maa_fight:
            result = addon.run('15-9', query_only=True)

        self.assertTrue(result)
        maa_fight.assert_not_called()

    def test_run_starts_maa_for_stage_in_stage_table(self):
        addon = self.make_addon()
        stage_code_map = {'15-9': {'code': '15-9'}}

        with patch(
            'Arknights.addons.contrib.start_sp_stage.get_stage_map',
            return_value=(stage_code_map, {}),
        ), patch(
            'Arknights.addons.contrib.maa.maa_cli.maa_fight',
            return_value={'error': False},
        ) as maa_fight:
            result = addon.run('15-9')

        self.assertTrue(result)
        maa_fight.assert_called_once_with('15-9', 0)

    def test_navigation_error_stops_before_combat(self):
        addon = self.make_addon()
        with patch(
            'Arknights.addons.contrib.start_sp_stage.get_stage_map',
            return_value=({'15-9': {'code': '15-9'}}, {}),
        ), patch(
            'Arknights.addons.contrib.maa.maa_cli.maa_fight',
            return_value={'error': True},
        ):
            with self.assertRaisesRegex(RuntimeError, '15-9'):
                addon.nav_and_combat('15-9')


if __name__ == '__main__':
    unittest.main()
