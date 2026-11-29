#!/usr/bin/env python3
"""Experimental NomadNet client for the local LoRD bridge.

Version: 0.3
"""
import json
import os
import re
import socket
import sys

LIB = os.environ.get('RNS_APPS_LIB') or os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), 'lib')
sys.path.insert(0, LIB)
import rnsapps as ra  # noqa: E402

VERSION = '0.3'
SOCKET = os.environ.get('RNS_LORD_SOCKET', '/data/apps/rns-lord.sock')
ANSI = re.compile(r'\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|.)')


def request(payload):
    data = json.dumps(payload, ensure_ascii=True).encode() + b'\n'
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
        conn.settimeout(5)
        conn.connect(SOCKET)
        conn.sendall(data)
        result = bytearray()
        while b'\n' not in result:
            part = conn.recv(8192)
            if not part:
                break
            result.extend(part)
            if len(result) > 65536:
                raise ValueError('Game response exceeded the limit')
    return json.loads(bytes(result).split(b'\n', 1)[0])


def clean(text):
    text = ANSI.sub('', str(text)).replace('\r\n', '\n').replace('\r', '\n')
    text = ''.join(ch for ch in text if ch == '\n' or ch == '\t' or ord(ch) >= 32)
    lines, skipped = [], False
    for line in text.split('\n'):
        if len(line) > 32 and sum(ch in '█▓▒░▀▄■▌▐' for ch in line) >= 4:
            if not skipped:
                lines.append('[Large artwork omitted.]')
            skipped = True
        else:
            lines.append(line)
            skipped = False
    return '\n'.join(lines)[-3500:]


def render():
    ident = ra.identity()
    out = [ra.heading('Legend of the Red Dragon'), 'Test game: characters may be reset.']
    if not ident:
        return '\n'.join(out + ['Identify to the node to play.', ra.nav()])
    op = ra.arg('op', 'open')
    if op not in ('open', 'step', 'close'):
        op = 'open'
    payload = {'op': op, 'identity': ident}
    if op in ('step', 'close'):
        payload['session'] = ra.var('sid')
    if op == 'step':
        choice = ra.unquote(ra.var('choice'))
        payload['input'] = '\r' if choice == '__enter__' else choice if choice else ra.field('answer')
        payload['revision'] = ra.int_var('rev', -1)
    try:
        state = request(payload)
    except (OSError, ValueError, json.JSONDecodeError):
        return '\n'.join(out + [ra.color('The game service is unavailable. Try again later.', ra.C_WARN), ra.nav()])
    if state.get('error'):
        out += [ra.color(state['error'], ra.C_WARN), '']
    if state.get('closed'):
        return '\n'.join(out + ['Session closed.', ra.link('Open game', 'lord'), ra.nav()])
    text = clean(state.get('text', ''))
    if text:
        out += [ra.literal(text), '']
    pending = state.get('pending')
    if pending:
        revision = state.get('revision', -1)
        session = state.get('session', '')
        options = pending.get('options', [])[:24]
        has_continue = any(opt.get('key') in ('\r', 'any') for opt in options)
        for opt in options:
            key = opt.get('key', '')
            label = opt.get('label', '')
            if isinstance(key, str) and isinstance(label, str) and key and len(key) <= 20:
                choice = '__enter__' if key in ('\r', 'any') else ra.quote(key)
                out.append(ra.link(label[:32], 'lord', op='step', rev=revision, sid=session, choice=choice))
        if not (pending.get('kind') == 'key' and len(options) == 1 and has_continue):
            out += ['', 'Command:', ra.input_field('answer', min(max(pending.get('max', 1), 1), 40)),
                    ra.submit('Send', 'lord', 'answer', op='step', rev=revision, sid=session)]
            if pending.get('kind') == 'key' and not has_continue:
                out.append(ra.link('Continue / Enter', 'lord', op='step', rev=revision, sid=session, choice='__enter__'))
    elif state.get('ended'):
        out.append(ra.link('Open game', 'lord'))
    else:
        out += ['The game is loading.', ra.link('Refresh', 'lord')]
    out += ['', ra.link('Leave game', 'lord', op='close', sid=state.get('session', ''))]
    return '\n'.join(out + [ra.nav()])


if __name__ == '__main__':
    ra.run(render)
