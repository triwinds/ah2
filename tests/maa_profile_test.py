import tomllib
import unittest
from unittest.mock import patch

from Arknights.addons.contrib.maa import maa_cli


class MaaProfileTest(unittest.TestCase):
    def test_tasks_and_profile_use_config_v2(self):
        for name in ('profiles/default', 'tasks/my_tasks', 'tasks/training_probe'):
            with self.subTest(name=name):
                with (maa_cli.my_config_path / (name + '.toml')).open('rb') as f:
                    self.assertEqual(tomllib.load(f)['version'], 2)

    def test_startup_uses_profile_client(self):
        with patch.object(maa_cli, 'inited', True), patch.object(
                maa_cli, 'execute_maa_command') as command:
            maa_cli.maa_startup(client_type='Official')
            command.assert_called_once_with(['startup'], timeout=120)
            with self.assertRaises(ValueError):
                maa_cli.maa_startup(client_type='Bilibili')
            command.assert_called_once()
