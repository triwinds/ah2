import socket
import threading
import time
import unittest

from scrcpy_control_session import ScrcpyControlSession


class ControlHandshakeTest(unittest.TestCase):
    def setUp(self):
        self.listener = socket.socket()
        self.listener.bind(('127.0.0.1', 0))
        self.listener.listen()
        self.listener.settimeout(0.1)
        self.port = self.listener.getsockname()[1]
        self.stop = threading.Event()
        self.connections = []
        self.thread_errors = []

    def tearDown(self):
        self.stop.set()
        for conn in self.connections:
            conn.close()
        self.listener.close()
        if hasattr(self, 'thread'):
            self.thread.join(timeout=1)
        if self.thread_errors:
            raise self.thread_errors[0]

    def serve(self, handler):
        def run():
            try:
                handler()
            except OSError as error:
                if not self.stop.is_set():
                    self.thread_errors.append(error)
            except Exception as error:
                self.thread_errors.append(error)

        self.thread = threading.Thread(target=run, daemon=True)
        self.thread.start()

    def accept(self):
        while not self.stop.is_set():
            try:
                conn, _ = self.listener.accept()
                self.connections.append(conn)
                return conn
            except socket.timeout:
                pass
        raise OSError('test server stopped')

    def session(self):
        session = ScrcpyControlSession(type('Device', (), {'serial': 'test'})())
        session.START_TIMEOUT_SECONDS = 0.4
        session.CONNECT_RETRY_INTERVAL_SECONDS = 0.01
        return session

    def test_retries_tcp_tunnel_that_closes_before_server_ready(self):
        def handler():
            self.accept().close()  # adb's TCP listener is up, Android is not.
            conn = self.accept()
            time.sleep(0.03)
            conn.sendall(b'\x00')
            self.assertEqual(conn.recv(4), b'ping')
            conn.sendall(b'pong')

        self.serve(handler)
        with self.session()._connect_control_socket(self.port) as conn:
            conn.settimeout(0.5)
            conn.sendall(b'ping')
            self.assertEqual(conn.recv(4), b'pong')
        self.assertEqual(len(self.connections), 2)

    def test_retries_invalid_readiness_marker(self):
        def handler():
            conn = self.accept()
            conn.sendall(b'!')
            conn.close()
            self.accept().sendall(b'\x00')
            self.stop.wait(1)

        self.serve(handler)
        with self.session()._connect_control_socket(self.port) as conn:
            self.assertIsNone(conn.gettimeout())
        self.assertEqual(len(self.connections), 2)

    def test_tcp_connection_without_handshake_times_out_and_is_closed(self):
        def handler():
            conn = self.accept()
            self.assertEqual(conn.recv(1), b'')

        self.serve(handler)
        started = time.monotonic()
        with self.assertRaises(TimeoutError):
            self.session()._connect_control_socket(self.port)
        self.assertLess(time.monotonic() - started, 1)


if __name__ == '__main__':
    unittest.main()
