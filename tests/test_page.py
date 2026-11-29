"""Exercise the page's request boundary without a game service."""
import json
import os
import socket
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APPS_LIB = Path(os.environ.get('RNS_APPS_LIB', ROOT.parent / 'rns-apps' / 'lib'))


class PageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.socket_path = os.path.join(self.temp.name, 'sock')
        self.env = {'PATH': os.environ['PATH'], 'RNS_APPS_LIB': str(APPS_LIB),
                    'RNS_APPS_DATA': self.temp.name, 'RNS_LORD_SOCKET': self.socket_path}

    def tearDown(self):
        self.temp.cleanup()

    def call(self, payload, extra):
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server.bind(self.socket_path)
        server.listen(1)
        received = []
        def serve():
            with server:
                conn, _ = server.accept()
                with conn:
                    data = b''
                    while b'\n' not in data:
                        data += conn.recv(4096)
                    received.append(json.loads(data))
                    conn.sendall(json.dumps(payload).encode() + b'\n')
        thread = threading.Thread(target=serve, daemon=True)
        thread.start()
        result = subprocess.run([str(ROOT / 'pages/lord.mu')], env={**self.env, **extra},
                                capture_output=True, text=True, timeout=8, check=True)
        thread.join(timeout=3)
        self.assertFalse(thread.is_alive())
        return result.stdout, received[0]

    def test_guest_cannot_start_game(self):
        out = subprocess.check_output([str(ROOT / 'pages/lord.mu')], env=self.env, text=True)
        self.assertIn('Identify to the node to play', out)
        self.assertFalse(os.path.exists(self.socket_path))

    def test_only_verified_identity_is_forwarded(self):
        identity = 'a' * 32
        state = {'session': 'nonce', 'revision': 7, 'text': 'Room `Ffff', 'pending': {'kind': 'key', 'max': 1,
                 'options': [{'key': 'E', 'label': 'Enter'}]}, 'ended': False}
        out, req = self.call(state, {'remote_identity': identity, 'var_identity': 'b' * 32})
        self.assertEqual(req, {'op': 'open', 'identity': identity})
        self.assertIn('`=\nRoom \'Ffff\n`=', out)
        self.assertIn('Enter', out)
        self.assertIn('rev=7', out)

    def test_any_key_button_sends_enter(self):
        state = {'session': 'nonce', 'revision': 7, 'text': 'Continue?',
                 'pending': {'kind': 'key', 'max': 1, 'options': [{'key': 'any', 'label': 'Continue'}]}, 'ended': False}
        out, _ = self.call(state, {'remote_identity': 'a' * 32})
        self.assertIn('choice=__enter__', out)
        self.assertNotIn('choice=any', out)
        self.assertNotIn('Continue / Enter', out)
        self.assertNotIn('Command:', out)

    def test_field_and_link_actions_forward_with_revision(self):
        identity = 'a' * 32
        state = {'session': 'nonce', 'revision': 8, 'text': 'Next', 'pending': None, 'ended': False}
        _, req = self.call(state, {'remote_identity': identity, 'var_op': 'step',
                                  'var_rev': '7', 'var_sid': 'nonce', 'field_answer': 'X'})
        self.assertEqual(req, {'op': 'step', 'identity': identity, 'input': 'X', 'revision': 7, 'session': 'nonce'})


if __name__ == '__main__':
    unittest.main()
