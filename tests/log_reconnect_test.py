import ast
import collections
import json
import logging
from pathlib import Path
import unittest
from unittest.mock import Mock
import uuid


class LogReconnectTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Avoid web_admin's process-wide gevent monkey patch in the test runner.
        path = Path(__file__).resolve().parents[1] / 'web_admin.py'
        tree = ast.parse(path.read_text(encoding='utf-8'))
        handler = next(n for n in tree.body if isinstance(n, ast.ClassDef)
                       and n.name == 'MemoryLogHandler')
        namespace = dict(globals())
        exec(compile(ast.Module(body=[handler], type_ignores=[]), str(path), 'exec'), namespace)
        cls.handler_class = namespace['MemoryLogHandler']

    def setUp(self):
        self.handler = self.handler_class(capacity=3)
        self.handler.setFormatter(logging.Formatter('%(message)s'))
        self.logger = logging.Logger('test')
        self.logger.addHandler(self.handler)

    def subscribe(self, after='0'):
        ws = Mock()
        messages = []
        ws.send.side_effect = lambda data: messages.append(json.loads(data))
        self.handler.subscribe(ws, after)
        return ws, messages

    def test_resume_keeps_identical_messages_and_skips_seen_entries(self):
        self.logger.info('same')
        ws, first = self.subscribe()
        self.handler.sockets.pop(ws)
        self.logger.info('same')
        _, resumed = self.subscribe(first[0]['cursor'])
        self.logger.info('live')
        self.assertEqual([m['message'] for m in resumed], ['same', 'live'])
        self.assertNotEqual(first[0]['cursor'], resumed[0]['cursor'])
        _, unchanged = self.subscribe(resumed[-1]['cursor'])
        self.assertEqual(unchanged, [])

    def test_expired_cursor_replays_only_retained_entries(self):
        ws, initial = self.subscribe()
        self.logger.info('expired')
        self.handler.sockets.pop(ws)
        for i in range(4):
            self.logger.info(str(i))
        _, resumed = self.subscribe(initial[0]['cursor'])
        self.assertEqual([m['message'] for m in resumed], ['1', '2', '3'])

    def test_logs_arriving_during_replay_are_delivered_once(self):
        self.logger.info('first')
        self.logger.info('second')
        ws = Mock()
        delivered = []

        def send(data):
            delivered.append(json.loads(data)['message'])
            if len(delivered) == 1:
                self.logger.info('during replay')

        ws.send.side_effect = send
        self.handler.subscribe(ws, '0')
        self.logger.info('live')
        self.assertEqual(delivered, ['first', 'second', 'during replay', 'live'])

    def test_old_clients_still_receive_text(self):
        self.logger.info('first')
        ws = Mock()
        self.handler.subscribe(ws)
        self.logger.info('second')
        self.assertEqual([c.args[0] for c in ws.send.call_args_list], ['first', 'second'])
