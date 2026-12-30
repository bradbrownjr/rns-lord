"""Full local game smoke test; requires upstream dependencies to be installed."""
import json
import os
import re
import signal
import socket
import sqlite3
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_TSX = ROOT / 'vendor/lord-ts/node_modules/.bin/tsx'
RUNNER = Path(os.environ.get('RNS_LORD_TSX', DEFAULT_TSX))


@unittest.skipUnless(RUNNER.exists(), 'Install upstream dependencies or set RNS_LORD_TSX')
class BridgeIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.socket = os.path.join(self.tmp.name, 'bridge.sock')
        preload = Path(self.tmp.name) / 'deterministic.cjs'
        preload.write_text('Math.random = () => 0;\n')
        env = {**os.environ, 'RNS_LORD_SOCKET': self.socket,
               'LORD_RUNTIME_DIR': os.path.join(self.tmp.name, 'runtime'),
               'NODE_OPTIONS': '--require=' + str(preload),
               # Tests open many sessions; test_new_sessions_are_rate_limited
               # checks the node-wide limit itself.
               'RNS_LORD_NEW_SESSIONS_PER_MIN': '1000'}
        self.env = env
        self.start_bridge()
        self.ident = 'a' * 32

    def start_bridge(self, **extra):
        self.proc = subprocess.Popen([str(RUNNER), str(ROOT / 'src/bridge.ts')], cwd=ROOT,
                                     env={**self.env, **extra}, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.PIPE, start_new_session=True)
        for _ in range(150):
            if os.path.exists(self.socket):
                break
            if self.proc.poll() is not None:
                self.fail('Bridge failed: ' + self.proc.stderr.read().decode(errors='replace'))
            time.sleep(0.1)
        else:
            self.fail('Bridge did not start')

    def hard_kill(self):
        # tsx runs the bridge in a child process. Kill the whole group, as
        # `docker rm -f` does; killing only tsx leaves the bridge running.
        os.killpg(self.proc.pid, signal.SIGKILL)
        self.proc.wait(timeout=5)
        self.proc.stderr.close()

    def stop_bridge(self):
        self.proc.terminate()
        self.proc.wait(timeout=8)
        self.proc.stderr.close()

    def restart_bridge(self, **extra):
        self.stop_bridge()
        self.start_bridge(**extra)

    def probe(self, mode, **extra):
        env = {**self.env, 'LORD_RUNTIME_DIR': os.path.join(self.tmp.name, 'probe-' + mode), **extra}
        result = subprocess.run([str(RUNNER), str(ROOT / 'tests/bridge_probe.ts'), mode], cwd=ROOT,
                                env=env, capture_output=True, text=True, timeout=180)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout.strip().splitlines()[-1])

    def online_flags(self):
        db = sqlite3.connect(os.path.join(self.tmp.name, 'runtime', 'lord.db'))
        try:
            rows = [json.loads(row[0]) for row in db.execute('SELECT data FROM players')]
            return {row.get('name'): bool(row.get('on_now')) for row in rows}
        finally:
            db.close()

    def enter_town(self, identity, name):
        self.ident = identity
        state = self.advance_to(self.send('open'), 'Enter the Realm')
        for value in ('E', 'Y', name, 'Y', 'M', 'K'):
            state = self.step(state, value)
        return self.advance_to(state, 'Forest')

    def tearDown(self):
        self.proc.terminate()
        try:
            self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait(timeout=5)
        self.proc.stderr.close()
        self.tmp.cleanup()

    def send(self, op, **kw):
        with socket.socket(socket.AF_UNIX) as conn:
            conn.settimeout(10)
            conn.connect(self.socket)
            conn.sendall(json.dumps({'op': op, 'identity': self.ident, **kw}).encode() + b'\n')
            data = b''
            while b'\n' not in data:
                chunk = conn.recv(8192)
                if not chunk:
                    self.fail('Bridge closed without a response')
                data += chunk
            return json.loads(data)

    def step(self, state, value):
        time.sleep(0.26)
        next_state = self.send('step', revision=state['revision'], session=state['session'], input=value)
        self.assertNotIn('error', next_state)
        return next_state

    def advance_to(self, state, label, limit=20):
        for _ in range(limit):
            pending = state.get('pending') or {}
            options = pending.get('options', [])
            if any(label in option['label'] for option in options):
                return state
            key = next((o['key'] for o in options if o['key'] in ('\r', 'C')), None)
            self.assertIsNotNone(key, 'Unexpected prompt: ' + repr(pending))
            state = self.step(state, key)
        self.fail('Did not reach ' + label)

    def send_error(self, op, **kw):
        time.sleep(0.26)
        return self.send(op, **kw).get('error', '')

    def player_gold(self):
        db = sqlite3.connect(os.path.join(self.tmp.name, 'runtime', 'lord.db'))
        try:
            rows = [json.loads(row[0]) for row in db.execute('SELECT data FROM players')]
            return next(row['gold'] for row in rows if row.get('name') == 'WagerRanger')
        finally:
            db.close()

    def test_sessions_share_one_storage(self):
        result = self.probe('shared')
        self.assertTrue(result['sameStorage'], result)
        self.assertTrue(result['lockVisible'], result)
        self.assertTrue(result['messageVisible'], result)
        self.assertEqual(result['handlesOpen'], 1, result)
        self.assertEqual(result['handlesAfterClose'], 0, result)

    def test_closing_a_stuck_upstream_duel_ends_the_game(self):
        # The probe restores upstream's real-time duel, which waits without a prompt.
        result = self.probe('duel')
        self.assertTrue(result['stuck'], result)
        self.assertTrue(result['settled'], result)
        self.assertLess(result['settleMs'], 3000, result)
        self.assertTrue(result['attackerOffline'], result)

    def test_sweep_drops_a_session_that_ignores_closing(self):
        result = self.probe('stuck', RNS_LORD_STUCK_MS='300')
        self.assertEqual(result, {'wasRetiring': True, 'dropped': True, 'ended': True, 'offline': True})

    def test_attacking_an_online_player_is_refused_without_hanging(self):
        self.enter_town('b' * 32, 'OnlineTarget')
        state = self.enter_town('a' * 32, 'OnlineHunter')
        started = time.monotonic()
        state = self.step(state, 'S')
        state = self.advance_to(state, 'Search for player')
        state = self.step(state, 'S')
        self.assertEqual(state['pending']['kind'], 'line')
        state = self.step(state, 'OnlineTarget')
        state = self.advance_to(state, 'Yes')
        state = self.step(state, 'Y')
        state = self.advance_to(state, 'Yes')
        self.assertIn('Attack', state['text'])
        state = self.step(state, 'Y')
        text = ' '.join(re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]', '', state['text']).split())
        self.assertIn('currently online', text)
        self.assertIn('Live duels need both warriors', text)
        self.assertIsNotNone(state['pending'], repr(state))
        state = self.advance_to(state, 'Search for player')
        self.assertLess(time.monotonic() - started, 30)
        db = sqlite3.connect(os.path.join(self.tmp.name, 'runtime', 'lord.db'))
        try:
            rows = [json.loads(row[0]) for row in db.execute('SELECT data FROM players')]
        finally:
            db.close()
        hunter = next(row for row in rows if row.get('name') == 'OnlineHunter')
        self.assertEqual(hunter['pvp_fights'], 3)

    def test_stale_online_players_are_cleared_on_startup(self):
        self.enter_town(self.ident, 'StaleRanger')
        self.assertTrue(self.online_flags()['StaleRanger'])
        # A hard kill skips shutdown, as `docker rm -f` did.
        self.hard_kill()
        self.assertTrue(self.online_flags()['StaleRanger'])
        self.start_bridge()
        for _ in range(150):
            try:
                if 'session' in self.send('open', identity='f' * 32):
                    break
            except (ConnectionRefusedError, FileNotFoundError):
                time.sleep(0.1)
        else:
            self.fail('Bridge did not restart')
        self.assertFalse(self.online_flags()['StaleRanger'])

    def test_sigterm_marks_players_offline(self):
        self.enter_town(self.ident, 'TermRanger')
        self.assertTrue(self.online_flags()['TermRanger'])
        self.proc.terminate()
        self.assertEqual(self.proc.wait(timeout=8), 0)
        self.assertFalse(self.online_flags()['TermRanger'])
        self.start_bridge()

    def test_full_node_evicts_least_recently_used_idle_session(self):
        self.restart_bridge(RNS_LORD_MAX_SESSIONS='2', RNS_LORD_EVICT_IDLE_MS='1000')
        first = self.send('open', identity='1' * 32)
        self.send('open', identity='2' * 32)
        self.assertIn('busy', self.send('open', identity='3' * 32)['error'])
        time.sleep(1.1)
        self.send('open', identity='2' * 32)  # keep the second session in use
        third = self.send('open', identity='3' * 32)
        self.assertIn('session', third)
        self.assertIn('Session ended', self.send_error(
            'step', identity='1' * 32, session=first['session'], revision=first['revision'], input='\r'))

    def test_session_without_input_expires_quickly(self):
        self.restart_bridge(RNS_LORD_FIRST_INPUT_MS='800', RNS_LORD_SWEEP_MS='100')
        idle = self.send('open', identity='1' * 32)
        self.ident = '2' * 32
        played = self.step(self.send('open'), '\r')
        time.sleep(1.5)
        self.assertIn('Session ended', self.send_error(
            'step', identity='1' * 32, session=idle['session'], revision=idle['revision'], input='\r'))
        self.assertEqual(self.send('open')['session'], played['session'])

    def test_new_sessions_are_rate_limited_node_wide(self):
        self.restart_bridge(RNS_LORD_NEW_SESSIONS_PER_MIN='2')
        self.assertIn('session', self.send('open', identity='1' * 32))
        self.assertIn('session', self.send('open', identity='2' * 32))
        self.assertIn('Try again in a minute', self.send('open', identity='3' * 32)['error'])
        # Existing sessions are unaffected.
        self.assertIn('session', self.send('open', identity='1' * 32))

    def test_interrupted_guessing_game_keeps_the_wager(self):
        state = self.advance_to(self.send('open'), 'Enter the Realm')
        for value in ('E', 'Y', 'WagerRanger', 'Y', 'M', 'K'):
            state = self.step(state, value)
        state = self.advance_to(state, 'Forest')
        state = self.step(state, 'O')
        timer = next(item['key'] for item in state['pending']['options'] if 'guessing game' in item['label'])
        state = self.step(state, timer)
        state = self.step(state, 'Y')
        before = self.player_gold()
        state = self.step(state, '10')
        self.assertEqual(self.player_gold(), before - 10)
        time.sleep(0.26)
        self.assertEqual(self.send('close', session=state['session']), {'closed': True})
        self.assertEqual(self.player_gold(), before - 10)
        time.sleep(0.26)
        state = self.advance_to(self.send('open'), 'Enter the Realm')
        state = self.step(state, 'E')
        state = self.advance_to(state, 'Forest')
        self.assertIn('WagerRanger', state['text'])
        self.assertEqual(self.player_gold(), before - 10)

    def test_realtime_arcade_is_blocked_without_spending_a_turn(self):
        state = self.advance_to(self.send('open'), 'Enter the Realm')
        for value in ('E', 'Y', 'ArcadeRanger', 'Y', 'M', 'K'):
            state = self.step(state, value)
        state = self.advance_to(state, 'Forest')
        state = self.step(state, 'O')
        temple = next(o['key'] for o in state['pending']['options'] if 'Felicity' in o['label'])
        state = self.step(state, temple)
        state = self.advance_to(state, 'Go Behind Temple')
        state = self.step(state, 'G')
        state = self.advance_to(state, 'Visit the Arcade')
        state = self.step(state, 'C')
        state = self.advance_to(state, 'unavailable')
        self.assertTrue(any('unavailable' in o['label'] for o in state['pending']['options']), repr(state))
        time.sleep(0.26)
        blocked = self.send('step', session=state['session'], revision=state['revision'], input='p')
        self.assertIn('live keyboard', blocked['error'])
        self.assertEqual(blocked['revision'], state['revision'])
        state = self.step(blocked, 'L')
        state = self.advance_to(state, 'Explore the Bushes')
        self.assertTrue(any('Explore the Bushes' in o['label'] for o in state['pending']['options']))

    def test_session_tokens_are_bound_to_identity(self):
        first = self.send('open')
        other_identity = 'b' * 32
        second = self.send('open', identity=other_identity)
        self.assertNotEqual(first['session'], second['session'])
        time.sleep(0.26)
        wrong = self.send('step', identity=other_identity, session=first['session'],
                          revision=second['revision'], input='\r')
        self.assertIn('error', wrong)
        again = self.send('open', identity=other_identity)
        self.assertEqual(again['revision'], second['revision'])
        self.assertEqual(self.send('open')['revision'], first['revision'])

    def test_two_players_can_enter_town_at_once(self):
        def enter(identity, name):
            self.ident = identity
            state = self.advance_to(self.send('open'), 'Enter the Realm')
            for value in ('E', 'Y', name, 'Y', 'M', 'K'):
                state = self.step(state, value)
            return self.advance_to(state, 'Forest')
        one = enter('a' * 32, 'FirstRanger')
        two = enter('b' * 32, 'SecondRanger')
        self.assertIn('FirstRanger', one['text'])
        self.assertIn('SecondRanger', two['text'])
        self.ident = 'a' * 32
        self.assertEqual(self.send('open')['session'], one['session'])
        after = self.step(one, 'F')
        self.assertTrue(any('Look for Something' in opt['label'] for opt in after['pending']['options']))
        self.ident = 'b' * 32
        self.assertEqual(self.send('open')['session'], two['session'])

    def test_character_persists_after_service_restart(self):
        state = self.advance_to(self.send('open'), 'Enter the Realm')
        for value in ('E', 'Y', 'RestartRanger', 'Y', 'M', 'K'):
            state = self.step(state, value)
        state = self.advance_to(state, 'Forest')
        self.assertIn('RestartRanger', state['text'])

        self.stop_bridge()
        self.assertFalse(os.path.exists(self.socket))
        self.start_bridge()
        state = self.advance_to(self.send('open'), 'Enter the Realm')
        state = self.step(state, 'E')
        state = self.advance_to(state, 'Forest')
        self.assertIn('RestartRanger', state['text'])


    def test_restart_recovers_stale_socket_without_replacing_live_service(self):
        # A second bridge must not take over a socket owned by this process.
        other = subprocess.run([str(RUNNER), str(ROOT / 'src/bridge.ts')], cwd=ROOT,
                               env=self.env, capture_output=True, text=True, timeout=10)
        self.assertNotEqual(other.returncode, 0)
        self.assertIn('already listening', other.stderr)
        self.assertIn('session', self.send('open'))

        # A hard kill leaves the socket behind on the persistent volume.
        self.hard_kill()
        self.assertTrue(os.path.exists(self.socket))
        self.start_bridge()
        for _ in range(150):
            if self.proc.poll() is not None:
                self.fail('Bridge failed to recover stale socket')
            try:
                response = self.send('open')
                if 'session' in response:
                    break
            except (ConnectionRefusedError, FileNotFoundError):
                time.sleep(0.1)
        else:
            self.fail('Bridge did not recover stale socket')
    def test_page_round_trip_and_socket_permissions(self):
        import stat
        self.assertEqual(stat.S_IMODE(os.stat(self.socket).st_mode), 0o600)
        page_env = {**os.environ, 'PATH': os.environ['PATH'], 'RNS_APPS_DATA': self.tmp.name,
                    'RNS_APPS_LIB': str(ROOT.parent / 'rns-apps' / 'lib'),
                    'RNS_LORD_SOCKET': self.socket, 'remote_identity': self.ident}
        def page(**kwargs):
            env = {**page_env, **kwargs}
            return subprocess.check_output([str(ROOT / 'pages/lord.mu')], env=env, text=True, timeout=10)
        first = page()
        self.assertIn('Legend of the Red Dragon', first)
        self.assertIn('Art off', first)
        self.assertIn('Use B&W', first)
        self.assertNotIn('[Large artwork omitted.]', first)
        self.assertIn('Enter / resume game', first)
        intro = page(var_op='play')
        self.assertIn('Continue', intro)
        self.assertTrue(any(char in intro for char in '█▓▒░▀▄'))
        self.assertNotIn('<more>', intro.lower())
        text_only = page(var_op='display', var_where='game', var_setting='art', var_value='off')
        self.assertIn('Art on', text_only)
        menu = page(var_op='play')
        self.assertIn('(E)nter the realm of the Dragon', menu)
        self.assertIn('choice=E', menu)
        self.assertIn('Command (blank = Enter):', menu)
        self.assertNotIn('<more>', menu.lower())
        self.assertNotIn('Something went wrong', menu)

    def test_barak_visit_can_return_to_town(self):
        state = self.advance_to(self.send('open'), 'Enter the Realm')
        for value in ('E', 'Y', 'BarakTester', 'Y', 'M', 'K'):
            state = self.step(state, value)
        state = self.advance_to(state, 'Forest')
        state = self.step(state, 'O')
        barak = next(o['key'] for o in state['pending']['options'] if 'Barak' in o['label'])
        state = self.step(state, barak)
        state = self.advance_to(state, 'Head back')
        state = self.step(state, 'H')
        state = self.advance_to(state, 'Quit')
        state = self.step(state, 'Q')
        state = self.advance_to(state, 'Forest')
        self.assertTrue(any('Forest' in o['label'] for o in state['pending']['options']))

    def test_numbered_expansion_menu_links_drive_line_input(self):
        state = self.advance_to(self.send('open'), 'Enter the Realm')
        for value in ('E', 'Y', 'MenuAudit', 'Y', 'M', 'K'):
            state = self.step(state, value)
        state = self.advance_to(state, 'Forest')
        state = self.step(state, 'O')
        self.assertEqual(state['pending']['kind'], 'line')
        env = {**os.environ, 'RNS_APPS_DATA': self.tmp.name,
               'RNS_APPS_LIB': str(ROOT.parent / 'rns-apps' / 'lib'),
               'RNS_LORD_SOCKET': self.socket, 'remote_identity': self.ident, 'var_op': 'play'}
        page = subprocess.check_output([str(ROOT / 'pages/lord.mu')], env=env, text=True, timeout=10)
        self.assertIn('`[(10) Sandtiger', page)
        self.assertIn('|choice=10]', page)
        self.assertNotIn('`[Sandtiger', page)
        time.sleep(0.26)
        env.update(var_op='step', var_rev=str(state['revision']), var_sid=state['session'], var_choice='10')
        result = subprocess.check_output([str(ROOT / 'pages/lord.mu')], env=env, text=True, timeout=10)
        self.assertNotIn('This screen has changed', result)
        self.assertNotIn('That answer is too long', result)
        self.assertNotIn('game service is unavailable', result)

    def test_character_choice_description_hides_echo(self):
        state = self.advance_to(self.send('open'), 'Enter the Realm')
        for value in ('E', 'Y', 'EchoTest', 'Y', 'M'):
            state = self.step(state, value)
        env = {**os.environ, 'RNS_APPS_DATA': self.tmp.name,
               'RNS_APPS_LIB': str(ROOT.parent / 'rns-apps' / 'lib'),
               'RNS_LORD_SOCKET': self.socket, 'remote_identity': self.ident, 'var_op': 'play'}
        page = subprocess.check_output([str(ROOT / 'pages/lord.mu')], env=env, text=True, timeout=10)
        for label in ('(K)illing A Lot Of Woodland Creatures',
                      '(D)abbling In The Mystical Forces',
                      '(L)ying, Cheating, And Stealing From The Blind'):
            self.assertIn('`[' + label + '`:', page)
        state = self.step(state, 'D')
        self.assertIn('explain the unexplainable', state['text'])
        env = {**os.environ, 'RNS_APPS_DATA': self.tmp.name,
               'RNS_APPS_LIB': str(ROOT.parent / 'rns-apps' / 'lib'),
               'RNS_LORD_SOCKET': self.socket, 'remote_identity': self.ident, 'var_op': 'play'}
        page = subprocess.check_output([str(ROOT / 'pages/lord.mu')], env=env, text=True, timeout=10)
        self.assertIn('explain the unexplainable', page)
        self.assertNotIn('`f`bD`f`b', page)

    def test_character_fight_reconnect_and_stale_action(self):
        state = self.advance_to(self.send('open'), 'Enter the Realm')
        state = self.step(state, 'E')
        state = self.step(state, 'Y')
        self.assertEqual(state['pending']['kind'], 'line')
        state = self.step(state, 'TestRanger')
        state = self.step(state, 'Y')
        state = self.step(state, 'M')
        state = self.step(state, 'K')
        state = self.advance_to(state, 'Forest')
        state = self.step(state, 'F')
        state = self.step(state, 'L')
        state = self.advance_to(state, 'Attack')
        same = self.send('open')
        self.assertEqual(same['revision'], state['revision'])
        old_revision = state['revision']
        state = self.step(state, 'A')
        self.assertNotEqual(state['revision'], old_revision)
        stale = self.send('step', revision=old_revision, session=state['session'], input='A')
        self.assertIn('error', stale)
        self.assertEqual(stale['revision'], state['revision'])
        old_session = state['session']
        time.sleep(0.26)
        self.assertEqual(self.send('close', session=old_session), {'closed': True})
        time.sleep(0.26)
        reopened = self.send('open')
        self.assertNotEqual(reopened['session'], old_session)
        replay = self.send('step', session=old_session, revision=reopened['revision'], input='\r')
        self.assertIn('error', replay)
        state = self.advance_to(reopened, 'Enter the Realm')
        state = self.step(state, 'E')
        state = self.advance_to(state, 'Forest')
        self.assertIn('TestRanger', state['text'])
        state = self.step(state, 'O')
        options = state['pending']['options']
        self.assertTrue(any('Lotto' in item['label'] for item in options))
        self.assertTrue(any('guessing game' in item['label'] for item in options))
        clean = re.sub(r'\x1b\[[0-?]*[ -/]*[@-~]', '', state['text'])
        self.assertIn("(1) Aragorn's guessing game", clean)
        lotto = next(item['key'] for item in options if 'Lotto' in item['label'])
        state = self.step(state, lotto)
        state = self.advance_to(state, 'Yes')
        state = self.step(state, 'Y')
        self.assertEqual(state['pending']['kind'], 'line')
        state = self.step(state, '1234')
        self.assertIn("Machine's Code", state['text'])
        state = self.advance_to(state, 'Continue')
        state = self.step(state, '\r')
        state = self.advance_to(state, 'guessing game')
        key = next(item['key'] for item in state['pending']['options'] if 'guessing game' in item['label'])
        state = self.step(state, key)
        self.assertRegex(state['text'], r'no\s+countdown')
        state = self.step(state, 'Y')
        self.assertEqual(state['pending']['kind'], 'line')
        state = self.step(state, '10')
        self.assertEqual(state['pending']['kind'], 'line')
        state = self.step(state, '2')
        self.assertIn('Too high', state['text'])
        state = self.step(state, '1')
        self.assertIn('Correct!', state['text'])


if __name__ == '__main__':
    unittest.main()
