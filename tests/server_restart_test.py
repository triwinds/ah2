import ast
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
import re
import subprocess
import threading
from typing import Optional
import unittest
from unittest.mock import MagicMock, patch


ROOT = Path(__file__).resolve().parents[1]


class ServerRestartTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Loading web_admin normally patches the runtime and initializes helpers.
        # Use its real restart methods with isolated process/OS dependencies.
        tree = ast.parse((ROOT / 'web_admin.py').read_text(encoding='utf-8'))
        admin = next(node for node in tree.body
                     if isinstance(node, ast.ClassDef) and node.name == 'WebAdmin')
        names = {'_get_systemd_restart_command', '_schedule_process_restart',
                 '_restart_process_worker', '_get_status'}
        cls.methods = [node for node in admin.body
                       if isinstance(node, ast.FunctionDef) and node.name in names]

    def setUp(self):
        self.os = SimpleNamespace(environ={}, execvpe=MagicMock())
        self.sys = SimpleNamespace(platform='linux', executable='/venv/bin/python',
                                   argv=['linux_schedule.py', '--example'])
        self.subprocess = SimpleNamespace(run=MagicMock())
        self.threading = SimpleNamespace(Thread=MagicMock())
        self.namespace = dict(os=self.os, sys=self.sys, re=re,
                              subprocess=self.subprocess, threading=self.threading,
                              time=MagicMock(), logging=MagicMock(), logger=MagicMock(),
                              Optional=Optional)
        module = ast.Module(body=self.methods, type_ignores=[])
        exec(compile(module, str(ROOT / 'web_admin.py'), 'exec'), self.namespace)
        self.admin = SimpleNamespace(_restart_lock=threading.Lock(),
                                     _restart_requested=False, _restart_error=None)
        for method in self.methods:
            setattr(self.admin, method.name,
                    self.namespace[method.name].__get__(self.admin))
        self.cgroup_data = '0::/system.slice/ah2-schedule.service\n'
        self.open_patch = patch('builtins.open', side_effect=lambda *a, **kw: StringIO(self.cgroup_data))
        self.cgroup = self.open_patch.start()
        self.addCleanup(self.open_patch.stop)

    def command(self, unit='ah2-schedule.service', user=False):
        return ['systemctl', *(['--user'] if user else []), '--no-block', 'restart', unit]

    def test_normal_start_uses_exec_with_original_arguments_and_environment(self):
        self.os.environ['EXAMPLE'] = 'kept'
        self.admin._schedule_process_restart()
        self.assertIsNone(self.threading.Thread.call_args.kwargs['args'][0])
        self.admin._restart_process_worker()
        self.os.execvpe.assert_called_once_with(
            '/venv/bin/python', ['/venv/bin/python', 'linux_schedule.py', '--example'],
            {'EXAMPLE': 'kept'})
        self.subprocess.run.assert_not_called()
        self.cgroup.assert_not_called()

    def test_windows_keeps_process_restart(self):
        self.sys.platform = 'win32'
        self.os.environ['AH2_SYSTEMD_UNIT'] = 'ah2-schedule.service'
        self.assertIsNone(self.admin._get_systemd_restart_command())

    def test_existing_system_service_detected_without_unit_file_update(self):
        self.os.environ['INVOCATION_ID'] = 'invocation'
        self.assertEqual(self.admin._get_systemd_restart_command(), self.command())

    def test_cgroup_v1_uses_systemd_controller(self):
        self.os.environ['INVOCATION_ID'] = 'invocation'
        self.cgroup_data = ('5:memory:/unrelated.service\n'
                            '1:name=systemd:/system.slice/custom@one.service/worker\n')
        self.assertEqual(self.admin._get_systemd_restart_command(),
                         self.command('custom@one.service'))

    def test_explicit_marker_supports_private_cgroup_namespace(self):
        self.os.environ['AH2_SYSTEMD_UNIT'] = 'custom@one.service'
        self.cgroup.side_effect = OSError('not available')
        self.assertEqual(self.admin._get_systemd_restart_command(),
                         self.command('custom@one.service'))

    def test_hybrid_cgroups_prefer_systemd_controller_over_empty_v2_path(self):
        self.os.environ['INVOCATION_ID'] = 'invocation'
        self.cgroup_data = ('0::/\n'
                            '1:name=systemd:/system.slice/ah2-schedule.service\n')
        self.assertEqual(self.admin._get_systemd_restart_command(), self.command())

    def test_user_unit_uses_user_manager(self):
        self.os.environ['INVOCATION_ID'] = 'invocation'
        self.cgroup_data = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/ah2.service\n'
        self.assertEqual(self.admin._get_systemd_restart_command(),
                         self.command('ah2.service', user=True))

    def test_unknown_systemd_unit_fails_without_scheduling_exec(self):
        self.os.environ['INVOCATION_ID'] = 'invocation'
        self.cgroup_data = '0::/\n'
        with self.assertRaisesRegex(RuntimeError, 'AH2_SYSTEMD_UNIT'):
            self.admin._schedule_process_restart()
        self.assertFalse(self.admin._restart_requested)
        self.threading.Thread.assert_not_called()
        self.os.execvpe.assert_not_called()

    def test_unreadable_cgroup_fails_without_unit_marker(self):
        self.os.environ['INVOCATION_ID'] = 'invocation'
        self.cgroup.side_effect = OSError('not available')
        with self.assertRaisesRegex(RuntimeError, 'AH2_SYSTEMD_UNIT'):
            self.admin._schedule_process_restart()
        self.assertFalse(self.admin._restart_requested)

    def test_invalid_unit_marker_is_rejected(self):
        self.os.environ['AH2_SYSTEMD_UNIT'] = '--all'
        with self.assertRaises(RuntimeError):
            self.admin._schedule_process_restart()

    def test_systemd_worker_submits_nonblocking_restart_and_never_execs(self):
        self.os.environ['INVOCATION_ID'] = 'invocation'
        self.assertTrue(self.admin._schedule_process_restart())
        command, = self.threading.Thread.call_args.kwargs['args']
        self.admin._restart_process_worker(command)
        self.subprocess.run.assert_called_once_with(
            self.command(), check=True, capture_output=True, text=True, timeout=10)
        self.os.execvpe.assert_not_called()
        self.assertTrue(self.admin._restart_requested)

    def test_permission_error_is_reported_and_allows_retry_without_exec(self):
        self.admin._restart_requested = True
        self.subprocess.run.side_effect = subprocess.CalledProcessError(
            1, self.command(), stderr='Access denied\n')
        self.admin._restart_process_worker(self.command())
        self.assertFalse(self.admin._restart_requested)
        self.assertEqual(self.admin._restart_error, 'Access denied')
        self.os.execvpe.assert_not_called()
        self.assertTrue(self.admin._schedule_process_restart())
        self.assertIsNone(self.admin._restart_error)

    def test_missing_systemctl_and_timeout_do_not_fall_back_to_exec(self):
        for error in [FileNotFoundError('systemctl'),
                      subprocess.TimeoutExpired(self.command(), 10)]:
            with self.subTest(error=error):
                self.admin._restart_requested = True
                self.subprocess.run.side_effect = error
                self.admin._restart_process_worker(self.command())
                self.assertFalse(self.admin._restart_requested)
                self.assertTrue(self.admin._restart_error)
                self.os.execvpe.assert_not_called()

    def test_duplicate_restart_request_does_not_spawn_another_worker(self):
        self.assertTrue(self.admin._schedule_process_restart())
        self.assertFalse(self.admin._schedule_process_restart())
        self.threading.Thread.assert_called_once()

    def test_worker_start_failure_allows_retry(self):
        self.threading.Thread.return_value.start.side_effect = RuntimeError('thread failed')
        with self.assertRaisesRegex(RuntimeError, 'thread failed'):
            self.admin._schedule_process_restart()
        self.assertFalse(self.admin._restart_requested)

    def test_exec_failure_is_reported(self):
        self.admin._restart_requested = True
        self.os.execvpe.side_effect = OSError('exec failed')
        self.admin._restart_process_worker()
        self.assertFalse(self.admin._restart_requested)
        self.assertEqual(self.admin._restart_error, 'exec failed')

    def test_status_exposes_restart_state_for_frontend_polling(self):
        self.admin.scheduler = SimpleNamespace(running=True, get_jobs=lambda: [])
        self.admin.helper_getter = lambda: None
        # Avoid loading emulator dependencies; _get_status tolerates their absence.
        with patch.dict('sys.modules', {'Arknights.addons.contrib.emulator_manager': None}):
            self.admin._restart_requested = True
            self.assertTrue(self.admin._get_status()['restart_pending'])
            self.admin._restart_requested = False
            self.admin._restart_error = 'Access denied'
            status = self.admin._get_status()
            self.assertFalse(status['restart_pending'])
            self.assertEqual(status['restart_error'], 'Access denied')


if __name__ == '__main__':
    unittest.main()
