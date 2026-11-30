"""Exercise selected LDY forest events through the real page/bridge boundary.

The dispatcher and random sequence are replaced only in a temporary runtime;
no test controls are exposed by the running game service.
"""
import json
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import subprocess
import time
import unittest

import test_bridge_integration as bridge_test

ROOT, RUNNER = bridge_test.ROOT, bridge_test.RUNNER


@unittest.skipUnless(RUNNER.exists(), 'Install upstream dependencies or set RNS_LORD_TSX')
class EventTests(unittest.TestCase):
    def setUp(self):
        self.bridge = bridge_test.BridgeIntegrationTests()
        self.bridge.setUp()
        self.bridge.proc.terminate()
        self.bridge.proc.wait(timeout=5)
        self.bridge.proc.stderr.close()
        self.runtime = Path(self.bridge.tmp.name) / 'runtime'
        self.runtime.mkdir(exist_ok=True)
        (Path(self.bridge.tmp.name) / 'deterministic.cjs').write_text('''
const fs = require('node:fs');
const path = require('node:path');
Math.random = () => {
  const name = path.join(process.env.LORD_RUNTIME_DIR, '.test-random.json');
  try {
    const values = JSON.parse(fs.readFileSync(name, 'utf8'));
    const value = values.shift();
    fs.writeFileSync(name, JSON.stringify(values));
    return value === undefined ? 0 : value;
  } catch { return 0; }
};
''')
        self.bridge.proc = subprocess.Popen([str(RUNNER), str(ROOT / 'src/bridge.ts')], cwd=ROOT,
                                            env=self.bridge.env, stdout=subprocess.DEVNULL,
                                            stderr=subprocess.PIPE)
        for _ in range(150):
            if Path(self.bridge.socket).exists():
                return
            if self.bridge.proc.poll() is not None:
                self.fail('Test bridge failed to start')
            time.sleep(.1)
        self.fail('Test bridge did not start')

    def tearDown(self):
        self.bridge.tearDown()

    def start_event(self, section, filename):
        (self.runtime / 'lord.ldy').write_text(
            '@#LORD\n@runsub {} {}\n@endquest\n'.format(section, filename))
        state = self.bridge.advance_to(self.bridge.send('open'), 'Enter the Realm')
        for value in ('E', 'Y', 'EventTester', 'Y', 'M', 'K'):
            state = self.bridge.step(state, value)
        state = self.bridge.advance_to(state, 'Forest')
        state = self.bridge.step(state, 'F')
        # Forest's first roll selects an event, the second selects LDY dispatch.
        (self.runtime / '.test-random.json').write_text('[0.21, 0.99]')
        return self.bridge.step(state, 'L')

    def page(self, state, **variables):
        env = {**os.environ, 'RNS_APPS_DATA': self.bridge.tmp.name,
               'RNS_APPS_LIB': str(ROOT.parent / 'rns-apps' / 'lib'),
               'RNS_LORD_SOCKET': self.bridge.socket, 'remote_identity': self.bridge.ident,
               'var_op': 'step', 'var_rev': str(state['revision']),
               'var_sid': state['session'], **variables}
        time.sleep(.26)
        return subprocess.check_output([str(ROOT / 'pages/lord.mu')], env=env, text=True, timeout=10)

    def player(self):
        with closing(sqlite3.connect(self.runtime / 'lord.db')) as db:
            return next(json.loads(row[0]) for row in db.execute('SELECT data FROM players')
                        if json.loads(row[0]).get('name') == 'EventTester')

    def test_twilight_market_map_purchase_through_page(self):
        state = self.start_event('TWILIGHT', 'twilight-market.ldy')
        self.assertIn('Twilight Market', state['text'])
        menu = self.page(state, var_choice='__enter__')
        for label in ('(A) The map seller - ancient charts and hidden paths',
                      '(B) The apothecary - bubbling potions and sharp smells',
                      '(C) The mask stall - faces for every occasion',
                      "(D) The shadow broker - buys things you can't hold",
                      '(E) The fortune teller - knows more than she should',
                      '(F) Leave immediately - this place feels wrong'):
            self.assertIn('`[' + label + '`:', menu)
        self.assertIn('|choice=A]', menu)
        self.assertNotIn('`[A`:', menu)
        self.assertNotIn('This screen has changed', menu)
        state = self.bridge.send('open')
        detail = self.page(state, var_choice='A')
        self.assertIn('map seller', detail.lower())
        state = self.bridge.send('open')
        result = self.page(state, var_choice='B')
        self.assertIn('2 forest fights', result)
        state = self.bridge.send('open')
        state = self.bridge.advance_to(state, 'Look for Something')
        self.assertEqual(self.player()['gold'], 405)
        self.assertEqual(self.player()['forest_fights'], 17)

    def play_choice(self, section, filename, choice, expected):
        state = self.start_event(section, filename)
        for _ in range(10):
            options = (state.get('pending') or {}).get('options', [])
            if len(options) > 1 and any(o.get('key') == choice for o in options):
                break
            self.assertEqual(len(options), 1, repr(state))
            self.assertIn(options[0]['key'], ('\r', 'any'))
            self.page(state, var_choice='__enter__')
            state = self.bridge.send('open')
        else:
            self.fail('Event choice was not reached')
        result = self.page(state, var_choice=choice)
        self.assertIn(expected.lower(), result.lower())
        self.assertNotIn('game service is unavailable', result)
        self.assertNotIn('This screen has changed', result)

    def test_merchant_leave_branch(self):
        self.play_choice('MERCHANT', 'merchant-gambit.ldy', 'L', 'respectful nod')

    def test_fey_decline_branch(self):
        self.play_choice('FEYBARGAIN', 'fey-bargain.ldy', 'E', 'bow instead')

    def test_trickster_refusal_branch(self):
        self.play_choice('TRICKSTER', 'trickster-sprite.ldy', 'Q', 'COWARD')

    def test_cursed_well_decline_through_page(self):
        state = self.start_event('CURWWELL', 'cursed-well.ldy')
        # Some events first show a story; advance only explicit Continue prompts.
        for _ in range(8):
            options = (state.get('pending') or {}).get('options', [])
            if any(o.get('key') == 'D' for o in options):
                break
            self.assertEqual(len(options), 1, repr(state))
            self.assertIn(options[0]['key'], ('\r', 'any'))
            self.page(state, var_choice='__enter__')
            state = self.bridge.send('open')
        else:
            self.fail('Cursed well choice was not reached')
        before = self.player()['gold']
        result = self.page(state, var_choice='D')
        self.assertNotIn('game service is unavailable', result)
        self.assertEqual(self.player()['gold'], before)


if __name__ == '__main__':
    unittest.main()
