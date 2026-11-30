#!/usr/bin/env python3
"""Drive one LDY forest event without touching the live game or waiting for RNG.

Example: python3 tests/probe_event.py TWILIGHT twilight-market.ldy A B
Arguments after the filename are menu keys; Continue prompts are automatic.
"""
import argparse
import re

from test_events import EventTests, ROOT

ANSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('section', help='LDY event section, for example TWILIGHT')
    parser.add_argument('filename', help='Bundled LDY filename, for example twilight-market.ldy')
    parser.add_argument('choices', nargs='*', help='Menu keys to submit in order')
    args = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_]+', args.section):
        parser.error('section must be a simple LDY section name')
    if not re.fullmatch(r'[A-Za-z0-9_-]+\.ldy', args.filename, re.I):
        parser.error('filename must be a simple bundled .ldy filename')
    candidates = list((ROOT / 'vendor' / 'lord-ts' / 'ldy').rglob(args.filename))
    if not candidates:
        parser.error('no bundled LDY file has that name')
    source = candidates[0].read_text(encoding='utf-8', errors='replace')
    if not re.search(r'^\s*@#' + re.escape(args.section) + r'\s*$', source, re.I | re.M):
        parser.error('that file does not contain the requested section')
    harness = EventTests()
    harness.setUp()
    try:
        state = harness.start_event(args.section, args.filename)
        choices = iter(args.choices)
        for _ in range(60):
            print(ANSI.sub('', state.get('text', '')).strip(), flush=True)
            pending = state.get('pending') or {}
            options = pending.get('options', [])
            if state.get('ended') or not pending:
                print('Event ended or has no prompt.', flush=True)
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
            rendered = harness.page(state, var_choice=selected)
            if 'This screen has changed' in rendered or 'game service is unavailable' in rendered:
                raise SystemExit('Page action failed: ' + rendered)
            state = harness.bridge.send('open')
        raise SystemExit('Stopped after 60 prompts')
    finally:
        harness.tearDown()


if __name__ == '__main__':
    main()
