"""Exercise the page's request boundary without a game service."""
import json
import importlib.machinery
import importlib.util
import sys
from unittest import mock
import os
import socket
import subprocess
import tempfile
import threading
import time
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
        env = {**self.env, 'var_op': 'play', **extra}
        if env.get('var_op') == 'display' and 'var_where' not in env:
            env['var_where'] = 'game'
        result = subprocess.run([str(ROOT / 'pages/lord.mu')], env=env,
                                capture_output=True, text=True, timeout=8, check=True)
        thread.join(timeout=3)
        self.assertFalse(thread.is_alive())
        os.unlink(self.socket_path)
        return result.stdout, received[0]

    def test_guest_cannot_start_game(self):
        out = subprocess.check_output([str(ROOT / 'pages/lord.mu')], env=self.env, text=True)
        self.assertIn('Identify to the node to play', out)
        self.assertFalse(os.path.exists(self.socket_path))

    def test_landing_and_display_changes_do_not_open_a_game_session(self):
        env = {**self.env, 'remote_identity': 'a' * 32}
        first = subprocess.check_output([str(ROOT / 'pages/lord.mu')], env=env, text=True)
        self.assertIn('Enter / resume game', first)
        self.assertIn('Art off', first)
        self.assertIn('Use B&W', first)
        self.assertIn('`Ff87', first)
        self.assertIn('|_____|', first)
        self.assertFalse(os.path.exists(self.socket_path))
        changed = subprocess.check_output([str(ROOT / 'pages/lord.mu')], env={**env,
            'var_op': 'display', 'var_where': 'home', 'var_setting': 'art', 'var_value': 'off'}, text=True)
        self.assertIn('Art on', changed)
        self.assertIn('Use B&W', changed)
        self.assertNotIn('`Ff87', changed)
        self.assertNotIn('|_____|', changed)
        self.assertFalse(os.path.exists(self.socket_path))

    def test_only_verified_identity_is_forwarded(self):
        identity = 'a' * 32
        state = {'session': 'nonce', 'revision': 7, 'text': 'Room `Ffff', 'pending': {'kind': 'key', 'max': 1,
                 'options': [{'key': 'E', 'label': 'Enter'}]}, 'ended': False}
        out, req = self.call(state, {'remote_identity': identity, 'var_identity': 'b' * 32})
        self.assertEqual(req, {'op': 'open', 'identity': identity})
        self.assertIn('Room \\`Ffff', out)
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

    def test_resume_keeps_an_existing_continue_prompt(self):
        state = {'session': 'nonce', 'revision': 8, 'text': 'A story event\n<more>',
                 'pending': {'kind': 'key', 'max': 1, 'options': [{'key': '\r', 'label': 'Continue'}]},
                 'ended': False}
        out, req = self.call(state, {'remote_identity': 'a' * 32})
        self.assertEqual(req, {'op': 'open', 'identity': 'a' * 32})
        self.assertIn('A story event', out)
        self.assertIn('Continue', out)
        self.assertNotIn('<more>', out.lower())

    def test_field_and_link_actions_forward_with_revision(self):
        identity = 'a' * 32
        state = {'session': 'nonce', 'revision': 8, 'text': 'Next', 'pending': None, 'ended': False}
        _, req = self.call(state, {'remote_identity': identity, 'var_op': 'step',
                                  'var_rev': '7', 'var_sid': 'nonce', 'field_answer': 'X'})
        self.assertEqual(req, {'op': 'step', 'identity': identity, 'input': 'X', 'revision': 7, 'session': 'nonce'})

    def test_blank_key_form_sends_enter(self):
        identity = 'a' * 32
        state = {'session': 'nonce', 'revision': 8, 'text': 'Next', 'pending': None, 'ended': False}
        _, req = self.call(state, {'remote_identity': identity, 'var_op': 'step',
                                  'var_rev': '7', 'var_sid': 'nonce', 'var_empty_enter': '1'})
        self.assertEqual(req['input'], '\r')

    def test_redundant_key_echo_is_hidden_even_on_stale_screen(self):
        state = {'session': 'nonce', 'revision': 8, 'text': 'D\r\n\r\n'
                 'You have always wanted to explain the unexplainable.',
                 'pending': {'kind': 'key', 'max': 1, 'options': [{'key': 'any', 'label': 'Continue'}]},
                 'ended': False, 'error': 'This screen has changed. Refresh before trying again.'}
        out, _ = self.call(state, {'remote_identity': 'a' * 32, 'var_op': 'step',
                                   'var_rev': '7', 'var_sid': 'nonce', 'var_choice': 'D'})
        self.assertNotIn('`f`bD`f`b', out)
        self.assertIn('You have always wanted to explain the unexplainable.', out)
        self.assertIn('This screen has changed', out)
        self.assertIn('Continue', out)

    def test_plain_text_drops_background_but_art_keeps_it(self):
        state = {'session': 'nonce', 'revision': 7,
                 'text': '\x1b[32;40mThe current game has been running \x1b[92;40m0\x1b[32;40m days.',
                 'pending': {'kind': 'key', 'max': 1, 'options': [{'key': 'Y', 'label': 'Yes'}]},
                 'ended': False}
        out, _ = self.call(state, {'remote_identity': 'a' * 32})
        self.assertIn('`F0a0The current game has been running ', out)
        self.assertNotIn('`B000', out)
        art = {**state, 'text': '\x1b[41m████\r\n████\x1b[0m'}
        out, _ = self.call(art, {'remote_identity': 'a' * 32})
        self.assertIn('`Ba00', out)

    def test_display_preferences_keep_the_game_prompt_and_support_all_modes(self):
        identity = 'a' * 32
        state = {'session': 'nonce', 'revision': 7,
                 'text': '\x1b[31m████ ART\x1b[0m\r\nYour turn: \\ `test',
                 'pending': {'kind': 'key', 'max': 1, 'options': [{'key': 'Y', 'label': 'Yes'}]},
                 'ended': False}
        out, req = self.call(state, {'remote_identity': identity})
        self.assertEqual(req, {'op': 'open', 'identity': identity})
        self.assertIn('`Fa00████ ART', out)
        self.assertIn('Your turn:', out)
        self.assertIn('Art off', out)
        self.assertIn('Use B&W', out)

        text_color, req = self.call(state, {'remote_identity': identity, 'var_op': 'display',
                                            'var_setting': 'art', 'var_value': 'off'})
        self.assertEqual(req, {'op': 'open', 'identity': identity})
        self.assertNotIn('████', text_color)
        self.assertIn('Art on', text_color)
        self.assertIn('Use B&W', text_color)
        time.sleep(0.3)
        text_mono, _ = self.call(state, {'remote_identity': identity, 'var_op': 'display',
                                         'var_setting': 'color', 'var_value': 'off'})
        self.assertNotIn('████', text_mono)
        self.assertIn('Use color', text_mono)
        time.sleep(0.3)
        art_mono, _ = self.call(state, {'remote_identity': identity, 'var_op': 'display',
                                        'var_setting': 'art', 'var_value': 'on'})
        self.assertIn('████ ART', art_mono)
        self.assertIn('Art off', art_mono)
        self.assertIn('Use color', art_mono)
        time.sleep(0.3)
        colored, _ = self.call(state, {'remote_identity': identity, 'var_op': 'display',
                                       'var_setting': 'color', 'var_value': 'on'})
        self.assertIn('`Fa00████ ART', colored)
        self.assertIn('Use B&W', colored)
        self.assertIn('\\`test', colored)
        self.assertIn('Yes', colored)

    def test_display_preferences_are_per_identity(self):
        state = {'session': 'nonce', 'revision': 1, 'text': 'Hi',
                 'pending': {'kind': 'key', 'max': 1, 'options': []}, 'ended': False}
        self.call(state, {'remote_identity': 'a' * 32, 'var_op': 'display',
                          'var_setting': 'color', 'var_value': 'off'})
        out, _ = self.call(state, {'remote_identity': 'b' * 32})
        self.assertIn('Use B&W', out)

    def test_menu_choices_are_links_in_the_original_text(self):
        state = {'session': 'nonce', 'revision': 7,
                 'text': 'Town\n(F)orest     (I)nn\nYour choice?',
                 'pending': {'kind': 'key', 'max': 1,
                             'options': [{'key': 'F', 'label': 'Forest'}, {'key': 'I', 'label': 'Inn'}]},
                 'ended': False}
        out, _ = self.call(state, {'remote_identity': 'a' * 32})
        self.assertIn('`[(F)orest`:/page/lord.mu`op=step|rev=7|sid=nonce|choice=F]', out)
        self.assertIn('`[(I)nn`:/page/lord.mu`op=step|rev=7|sid=nonce|choice=I]', out)
        self.assertNotIn('`[Forest`:', out)
        self.assertIn('Command (blank = Enter):', out)
        self.assertIn('empty_enter=1', out)
        self.assertNotIn('Other command', out)
        self.assertNotIn('Leave game', out)
        footer = out.split('\n-\n', 1)[1]
        self.assertIn('Art off', footer)
        self.assertIn('Use B&W', footer)
        self.assertIn('Main menu', footer)
        self.assertRegex(out, r'`<1\|f_answer`>`b `B357')

    def test_spaced_choice_labels_are_links_without_duplicate_menu(self):
        state = {'session': 'nonce', 'revision': 12,
                 'text': '  Which stall catches your eye?\r\n'
                         '  (A) The map seller - ancient charts and hidden paths\r\n'
                         '  (B) The apothecary - bubbling potions and sharp smells\r\n'
                         '  (C) The mask stall - faces for every occasion\r\n'
                         '  (D) The shadow broker - buys things you cannot hold\r\n'
                         '  (E) The fortune teller - knows more than she should\r\n'
                         '  (F) Leave immediately - this place feels wrong\r\n'
                         '  Which stall? [ABCDEF]',
                 'pending': {'kind': 'key', 'max': 1,
                             'options': [{'key': k, 'label': k} for k in 'ABCDEF']}, 'ended': False}
        out, _ = self.call(state, {'remote_identity': 'a' * 32})
        for key in 'ABCDEF':
            self.assertIn('`[(' + key + ') ', out)
            self.assertIn('|choice=' + key + ']', out)
            self.assertNotIn('`[' + key + '`:', out)
        self.assertEqual(out.count('|choice='), 6)
        self.assertIn('Which stall? [ABCDEF]', out)

    def test_gnome_dash_menu_and_outhouse_bracket_menu(self):
        gnome = {'session': 'nonce', 'revision': 7,
                 'text': '  A - Max hit points  You currently have 20\r\n'
                         '  B - Strength\r\n  C - Defense\r\n'
                         '  D - Charm\r\n  S - Secret Deals\r\n  P - Pick his pocket\r\n'
                         '  (Q exits), otherwise choose one.',
                 'pending': {'kind': 'key', 'max': 1,
                             'options': [{'key': k, 'label': k} for k in 'QABCDSP']}}
        out, _ = self.call(gnome, {'remote_identity': 'a' * 32})
        for key in 'ABCDSP':
            self.assertIn('`[' + key + ' - ', out)
            self.assertIn('|choice=' + key + ']', out)
            self.assertNotIn('`[' + key + '`:', out)
        # Q has only an exit instruction, so it remains a separate link.
        self.assertIn('choice=Q', out)
        outhouse = {'session': 'nonce', 'revision': 8,
                    'text': '  [G]o to the bathroom now.\r\n  [Q]uit, you can hold it.',
                    'pending': {'kind': 'key', 'max': 1,
                                'options': [{'key': k, 'label': k} for k in 'GQ']}}
        out, _ = self.call(outhouse, {'remote_identity': 'a' * 32})
        self.assertIn('`[(G)o to the bathroom now.`:', out)
        self.assertIn('`[(Q)uit, you can hold it.`:', out)
        self.assertEqual(out.count('|choice='), 2)

    def test_numbered_line_input_menu_links_choices(self):
        state = {'session': 'nonce', 'revision': 9,
                 'text': '  (1) First place\r\n  (10) Tenth place\r\n  Your choice:',
                 'pending': {'kind': 'line', 'max': 2,
                             'options': [{'key': '1', 'label': 'First place'},
                                         {'key': '10', 'label': 'Tenth place'}]}}
        out, _ = self.call(state, {'remote_identity': 'a' * 32})
        self.assertIn('`[(1) First place`:', out)
        self.assertIn('`[(10) Tenth place`:', out)
        self.assertIn('|choice=10]', out)
        self.assertEqual(out.count('|choice='), 2)
        self.assertIn('Answer:', out)

    def test_empty_pause_advances_but_story_and_errors_do_not(self):
        sys.path.insert(0, str(APPS_LIB))
        try:
            loader = importlib.machinery.SourceFileLoader('lord_page_test', str(ROOT / 'pages/lord.mu'))
            spec = importlib.util.spec_from_loader(loader.name, loader)
            page = importlib.util.module_from_spec(spec)
            loader.exec_module(page)
        finally:
            sys.path.pop(0)
        pending = {'kind': 'key', 'options': [{'key': 'any', 'label': 'Continue'}]}
        empty = {'text': '\x1b[0m\r\n<more>\r\n', 'session': 'nonce', 'revision': 7,
                 'pending': pending}
        next_state = {'text': '(A) The map seller', 'session': 'nonce', 'revision': 8,
                      'pending': {'kind': 'key', 'options': [{'key': 'A', 'label': 'A'}]}}
        with mock.patch.object(page, 'request', return_value=next_state) as request, \
             mock.patch.object(page.time, 'sleep'):
            self.assertEqual(page.skip_empty_pauses('a' * 32, empty), next_state)
            self.assertEqual(request.call_args.args[0]['input'], '\r')
            self.assertEqual(request.call_args.args[0]['revision'], 7)
            request.reset_mock()
            pause = {**empty, 'text': '<Pause>'}
            self.assertEqual(page.skip_empty_pauses('a' * 32, pause), next_state)
            request.reset_mock()
            story = {**empty, 'text': 'The market has opened!'}
            self.assertEqual(page.skip_empty_pauses('a' * 32, story), story)
            stale = {**empty, 'error': 'This screen has changed.'}
            self.assertEqual(page.skip_empty_pauses('a' * 32, stale), stale)
            request.assert_not_called()

    def test_default_prompt_after_menu_stays_outside_links(self):
        state = {'session': 'nonce', 'revision': 12,
                 'text': '  (C)ontinue   (T)odays happenings again  (Y)esterdays [C] : ',
                 'pending': {'kind': 'key', 'max': 1,
                             'options': [{'key': k, 'label': k} for k in 'CTY']}, 'ended': False}
        out, _ = self.call(state, {'remote_identity': 'a' * 32})
        self.assertIn('`[(Y)esterdays`:/page/lord.mu`op=step|rev=12|sid=nonce|choice=Y]', out)
        self.assertNotIn('`[(Y)esterdays [C]', out)
        self.assertIn('[C] :', out)
        self.assertEqual(out.count('|choice='), 3)

    def test_engine_wrapped_prose_and_choices_reflow_before_linking(self):
        state = {'session': 'nonce', 'revision': 7,
                 'text': '  As you remember your\r\n  childhood, you remember...\r\n\r\n'
                         '  (K)illing A Lot Of Woodland\r\n  Creatures\r\n'
                         '  (D)abbling In The Mystical\r\n  Forces\r\n'
                         '  (L)ying, Cheating, And\r\n  Stealing From The Blind\r\n\r\n'
                         '  Pick one.  (K,D,L) : ',
                 'pending': {'kind': 'key', 'max': 1,
                             'options': [{'key': k, 'label': k} for k in 'KDL']}, 'ended': False}
        out, _ = self.call(state, {'remote_identity': 'a' * 32})
        self.assertIn('As you remember your childhood, you remember...', out)
        for label in ('(K)illing A Lot Of Woodland Creatures',
                      '(D)abbling In The Mystical Forces',
                      '(L)ying, Cheating, And Stealing From The Blind'):
            self.assertIn('`[' + label + '`:', out)
        self.assertEqual(out.count('|choice='), 3)
        self.assertIn('Pick one.', out)

    def test_other_command_expands_a_form_without_advancing_the_game(self):
        state = {'session': 'nonce', 'revision': 7, 'text': '(F)orest',
                 'pending': {'kind': 'key', 'max': 1, 'options': [{'key': 'F', 'label': 'Forest'}]},
                 'ended': False}
        out, req = self.call(state, {'remote_identity': 'a' * 32, 'var_op': 'command'})
        self.assertEqual(req, {'op': 'open', 'identity': 'a' * 32})
        self.assertIn('Command (blank = Enter):', out)
        self.assertIn('rev=7', out)


if __name__ == '__main__':
    unittest.main()
