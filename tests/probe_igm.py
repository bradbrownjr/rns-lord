#!/usr/bin/env python3
"""Drive an expansion in an isolated game, without using the live BBS.

Example: python3 tests/probe_igm.py Barak H Q
Arguments after the expansion name are responses; Continue prompts are automatic.
"""
import argparse
import os
import re
import subprocess
import time

import test_bridge_integration as bridge_test

ANSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('name', help='A distinctive part of the expansion name')
    parser.add_argument('choices', nargs='*', help='Responses to send in order')
    args = parser.parse_args()
    harness = bridge_test.BridgeIntegrationTests()
    harness.setUp()
    try:
        state = harness.advance_to(harness.send('open'), 'Enter the Realm')
        for value in ('E', 'Y', 'ExpansionTester', 'Y', 'M', 'K'):
            state = harness.step(state, value)
        state = harness.advance_to(state, 'Forest')
        state = harness.step(state, 'O')
        found = [o for o in state['pending']['options'] if args.name.lower() in o['label'].lower()]
        if len(found) != 1:
            raise SystemExit('Expansion name must match exactly one menu entry')
        state = harness.step(state, found[0]['key'])
        env = {**os.environ, 'RNS_APPS_DATA': harness.tmp.name,
               'RNS_APPS_LIB': str(bridge_test.ROOT.parent / 'rns-apps' / 'lib'),
               'RNS_LORD_SOCKET': harness.socket, 'remote_identity': harness.ident}
        choices = iter(args.choices)
        for _ in range(60):
            print(ANSI.sub('', state.get('text', '')).strip(), flush=True)
            pending = state.get('pending') or {}
            options = pending.get('options', [])
            if state.get('ended') or not pending:
                print('Expansion ended or has no prompt.', flush=True)
                return
            if len(options) == 1 and options[0].get('key') in ('\r', 'any'):
                selected = '__enter__'
            else:
                print('Choices:', ', '.join(o['key'] for o in options) or '(text input)', flush=True)
                selected = next(choices, None)
                if selected is None:
                    return
                if options and selected.upper() not in {o['key'].upper() for o in options}:
                    raise SystemExit('Choice {} is not available here'.format(selected))
            env.update(var_op='step', var_rev=str(state['revision']),
                       var_sid=state['session'], var_choice=selected)
            time.sleep(.26)
            rendered = subprocess.check_output([str(bridge_test.ROOT / 'pages/lord.mu')],
                                               env=env, text=True, timeout=10)
            if 'This screen has changed' in rendered or 'game service is unavailable' in rendered:
                raise SystemExit('Page action failed: ' + rendered)
            state = harness.send('open')
        raise SystemExit('Stopped after 60 prompts')
    finally:
        harness.tearDown()


if __name__ == '__main__':
    main()
