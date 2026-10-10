import ast
from contextlib import nullcontext
from pathlib import Path
from types import ModuleType
import traceback
import unittest
from unittest.mock import MagicMock, patch


ROOT = Path(__file__).resolve().parents[1]


def load_function(path, name, namespace):
    # Importing the application initializes helpers, resets image logs, and patches
    # the runtime with gevent. Execute the actual function with isolated dependencies.
    tree = ast.parse((ROOT / path).read_text(encoding='utf-8'))
    function = next(node for node in tree.body
                    if isinstance(node, ast.FunctionDef) and node.name == name)
    module = ast.Module(body=[function], type_ignores=[])
    exec(compile(module, str(ROOT / path), 'exec'), namespace)
    return namespace[name]


class StartupFailureTest(unittest.TestCase):
    def setUp(self):
        self.helper = MagicMock()
        self.launcher = ModuleType('Arknights.configure_launcher')
        self.launcher.get_helper = MagicMock(return_value=self.helper)
        self.launcher.reconnect_helper = MagicMock()
        self.modules = patch.dict('sys.modules', {
            'Arknights.configure_launcher': self.launcher,
        })
        self.modules.start()
        self.addCleanup(self.modules.stop)
        self.namespace = {
            'os': MagicMock(name='os'),
            'time': MagicMock(),
            'logger': MagicMock(),
            'close_redroid': MagicMock(),
            'start_redroid': MagicMock(),
            'close_bluestacks': MagicMock(),
            'start_bluestacks': MagicMock(),
            'get_helper': self.launcher.get_helper,
            'start_and_login_arknights': MagicMock(return_value=(True, 'Logged in')),
            'maa_startup_with_retry': MagicMock(),
            'check_and_click_cache_repair': MagicMock(return_value=False),
            'start_and_login_arknights_adb': MagicMock(),
            'CommonAddon': object(),
            'Tuple': tuple,
        }
        self.namespace['os'].name = 'posix'
        self.restart = load_function(
            'Arknights/addons/contrib/emulator_manager/__init__.py',
            'restart_all', self.namespace,
        )

    def load_login(self):
        return load_function(
            'Arknights/addons/contrib/emulator_manager/__init__.py',
            'start_and_login_arknights', self.namespace,
        )

    def test_failed_login_retries_and_then_succeeds(self):
        login = self.namespace['start_and_login_arknights']
        login.side_effect = [(False, 'Resource error 1103'), (True, 'Logged in')]

        self.restart()

        self.assertEqual(login.call_count, 2)
        self.helper.control.adb.shell.assert_called_once_with(
            'am force-stop com.hypergryph.arknights')

    def test_failed_login_exhausts_retries_and_raises(self):
        login = self.namespace['start_and_login_arknights']
        login.return_value = (False, 'Resource error 1103')

        with self.assertRaisesRegex(RuntimeError, 'after 5 attempts: Resource error 1103'):
            self.restart()

        self.assertEqual(login.call_count, 5)
        self.assertEqual(self.helper.control.adb.shell.call_count, 4)

    def test_startup_exceptions_exhaust_retries_and_preserve_cause(self):
        failure = RuntimeError('Device offline')
        self.launcher.reconnect_helper.side_effect = failure

        with self.assertRaises(RuntimeError) as result:
            self.restart()

        self.assertIs(result.exception.__cause__, failure)
        self.assertEqual(self.launcher.reconnect_helper.call_count, 5)
        self.namespace['start_and_login_arknights'].assert_not_called()

    def test_windows_failed_login_raises_after_one_attempt(self):
        self.namespace['os'].name = 'nt'
        login = self.namespace['start_and_login_arknights']
        login.return_value = (False, 'Login failed')

        with self.assertRaisesRegex(RuntimeError, 'after 1 attempts: Login failed'):
            self.restart()

        login.assert_called_once_with(self.helper)

    def test_normal_login_does_not_run_adb_fallback(self):
        self.assertTrue(self.load_login()(self.helper)[0])
        self.namespace['maa_startup_with_retry'].assert_called_once_with(
            self.helper, max_retry=4)
        self.namespace['start_and_login_arknights_adb'].assert_not_called()

    def test_resource_repair_success_does_not_run_adb_fallback(self):
        self.namespace['maa_startup_with_retry'].side_effect = [RuntimeError('1103'), None]
        self.namespace['check_and_click_cache_repair'].return_value = True

        self.assertTrue(self.load_login()(self.helper)[0])

        self.namespace['start_and_login_arknights_adb'].assert_not_called()

    def test_adb_login_must_reach_home_screen(self):
        self.namespace['maa_startup_with_retry'].side_effect = RuntimeError('MAA failed')

        self.assertTrue(self.load_login()(self.helper)[0])

        self.helper.addon.return_value.back_to_main.assert_called_once()

    def test_resource_repair_exception_still_runs_adb_fallback(self):
        self.namespace['maa_startup_with_retry'].side_effect = RuntimeError('MAA failed')
        self.namespace['check_and_click_cache_repair'].side_effect = RuntimeError('Screenshot failed')

        self.assertTrue(self.load_login()(self.helper)[0])

        self.namespace['start_and_login_arknights_adb'].assert_called_once_with(self.helper)
        self.helper.addon.return_value.back_to_main.assert_called_once()

    def test_adb_home_check_failure_keeps_both_error_messages(self):
        self.namespace['maa_startup_with_retry'].side_effect = RuntimeError('MAA failed')
        self.helper.addon.return_value.back_to_main.side_effect = RuntimeError('Not at home')

        success, message = self.load_login()(self.helper)

        self.assertFalse(success)
        self.assertIn('MAA error: MAA failed', message)
        self.assertIn('ADB error: Not at home', message)


class ScheduleFailureTest(unittest.TestCase):
    def test_preparation_failure_is_handled_and_preserves_original_error(self):
        for step in ['shutdown_maa', 'update_cache']:
            with self.subTest(step=step):
                failure = RuntimeError('Preparation failed')
                namespace = {
                    'helper': None,
                    'task_execution_lock': lambda path: nullcontext(True),
                    'TASK_EXECUTION_LOCK_FILE': None,
                    'shutdown_maa': MagicMock(),
                    'update_cache': MagicMock(),
                    'clear_sanity': MagicMock(),
                    'send_by_tg_bot': MagicMock(side_effect=RuntimeError('Notification failed')),
                    'close_emulator': MagicMock(side_effect=RuntimeError('Cleanup failed')),
                    'logger': MagicMock(),
                    'traceback': traceback,
                }
                namespace[step].side_effect = failure
                do_works = load_function('linux_schedule.py', 'do_works', namespace)

                with self.assertRaises(RuntimeError) as result:
                    do_works()

                self.assertIs(result.exception, failure)
                namespace['clear_sanity'].assert_not_called()
                namespace['send_by_tg_bot'].assert_called_once()
                namespace['close_emulator'].assert_called_once()

    def test_startup_failure_stops_work_and_reaches_scheduler(self):
        for notification_fails, cleanup_fails in [(False, False), (True, False),
                                                 (False, True), (True, True)]:
            with self.subTest(notification_fails=notification_fails,
                              cleanup_fails=cleanup_fails):
                failure = RuntimeError('Game failed to start')
                namespace = {
                    'helper': None,
                    'task_execution_lock': lambda path: nullcontext(True),
                    'TASK_EXECUTION_LOCK_FILE': None,
                    'shutdown_maa': MagicMock(),
                    'update_cache': MagicMock(),
                    'check_emulator_is_alive': MagicMock(return_value=False),
                    'restart_all': MagicMock(side_effect=failure),
                    'reconnect_helper': MagicMock(),
                    'get_helper': MagicMock(),
                    'clear_sanity': MagicMock(),
                    'common_task': MagicMock(),
                    'send_by_tg_bot': MagicMock(),
                    'close_emulator': MagicMock(),
                    'logger': MagicMock(),
                    'traceback': traceback,
                }
                if notification_fails:
                    namespace['send_by_tg_bot'].side_effect = RuntimeError('Notification failed')
                if cleanup_fails:
                    namespace['close_emulator'].side_effect = RuntimeError('Cleanup failed')
                client = ModuleType('automator.control.adb.client')
                client.get_config_adb_server = MagicMock()
                do_works = load_function('linux_schedule.py', 'do_works', namespace)

                with patch.dict('sys.modules', {'automator.control.adb.client': client}):
                    with self.assertRaises(RuntimeError) as result:
                        do_works()

                self.assertIs(result.exception, failure)
                namespace['clear_sanity'].assert_not_called()
                namespace['common_task'].main.assert_not_called()
                namespace['send_by_tg_bot'].assert_called_once()
                namespace['close_emulator'].assert_called_once()


if __name__ == '__main__':
    unittest.main()
