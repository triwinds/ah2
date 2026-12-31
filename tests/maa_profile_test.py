import os
import subprocess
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

    def test_default_profile_uses_generic_adb_device(self):
        with (maa_cli.my_config_path / 'profiles/default.toml').open('rb') as f:
            profile = tomllib.load(f)
        self.assertNotIn('connection', profile)
        device = profile['device']
        self.assertEqual(device['type'], 'Generic')
        self.assertEqual(device['address'], '127.0.0.1:5555')
        self.assertEqual(device['controller']['type'], 'ADB')
        self.assertEqual(device['controller']['touch_mode'], 'MaaTouch')

    @unittest.skipUnless(maa_cli.maa_path.is_file(), 'maa-cli is not installed')
    def test_installed_cli_accepts_bundled_profile_and_tasks(self):
        for command in (['startup'], ['fight', '--times', '1000', '--series', '0', '1-7'],
                        ['run', 'my_tasks'], ['run', 'training_probe']):
            with self.subTest(command=command):
                result = subprocess.run(
                    [maa_cli.maa_path, *command, '--dry-run', '--batch'],
                    env={**os.environ, 'MAA_CONFIG_DIR': str(maa_cli.my_config_path)},
                    capture_output=True, text=True, timeout=15,
                )
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_hot_update_failure_does_not_downgrade_cli(self):
        failure = subprocess.CompletedProcess([], 1, 'Installed MaaCore v6.24.0', 'tls handshake eof')
        results = [subprocess.CompletedProcess([], 0, '', '')] + [failure] * 3
        with patch.object(maa_cli, 'download_maa_cli') as download, \
                patch.object(maa_cli.time, 'sleep') as sleep, \
                patch.object(subprocess, 'run', side_effect=results) as run, \
                self.assertLogs(maa_cli.logger, level='WARNING') as logs:
            maa_cli.update_maa()
        self.assertEqual([c.args[0][1:] for c in run.call_args_list],
                         [['self', 'update', 'beta']] + [['update', 'beta']] * 3)
        self.assertEqual(sleep.call_count, 2)
        download.assert_not_called()
        self.assertIn('tls handshake eof', logs.output[-1])

    def test_network_retry_stops_on_success(self):
        success = subprocess.CompletedProcess([], 0, '', '')
        results = [success, subprocess.CompletedProcess([], 1, '', 'Network error'), success]
        with patch.object(maa_cli.time, 'sleep') as sleep, \
                patch.object(subprocess, 'run', side_effect=results) as run, \
                self.assertLogs(maa_cli.logger, level='WARNING'):
            maa_cli.update_maa()
        self.assertEqual(run.call_count, 3)
        sleep.assert_called_once_with(1)

    def test_github_update_sources(self):
        with (maa_cli.my_config_path / 'cli.toml').open('rb') as f:
            config = tomllib.load(f)
        base = 'https://raw.githubusercontent.com/MaaAssistantArknights/MaaRelease/main/MaaAssistantArknights/api'
        self.assertEqual(config['core']['api_url'], base + '/version/')
        self.assertEqual(config['hot_update']['api_url'], base)

    def test_startup_uses_profile_client(self):
        with patch.object(maa_cli, 'inited', True), patch.object(
                maa_cli, 'execute_maa_command') as command:
            maa_cli.maa_startup(client_type='Official')
            command.assert_called_once_with(['startup'], timeout=120)
            with self.assertRaises(ValueError):
                maa_cli.maa_startup(client_type='Bilibili')
            command.assert_called_once()
