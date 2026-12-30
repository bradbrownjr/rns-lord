#!/usr/bin/env python3
"""Experimental NomadNet client for the local LoRD bridge.

Version: 1.6
"""
import json
import os
import re
import socket
import sys
import time

LIB = os.environ.get('RNS_APPS_LIB') or os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), 'lib')
sys.path.insert(0, LIB)
import rnsapps as ra  # noqa: E402

VERSION = '1.6'
SOCKET = os.environ.get('RNS_LORD_SOCKET', '/data/apps/rns-lord/bridge.sock')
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


# ANSI's eight normal and bright colors, translated to Micron's RGB palette.
PALETTE = ('000', 'a00', '0a0', 'aa0', '00a', 'a0a', '0aa', 'aaa',
           '555', 'f55', '5f5', 'ff5', '55f', 'f5f', '5ff', 'fff')
ART_CHARS = frozenset('█▓▒░▀▄■▌▐│─┌┐└┘├┤┬┴┼')
CSI = re.compile(r'\x1b\[([0-9;?]*)([ -/]*)([@-~])')
PREFS_FILE = 'lord_display.json'
LOGO = r""" _       ___   ____  ____
| |     / _ \ |  _ \|  _ \
| |    | | | || |_) | | | |
| |___ | |_| ||  _ <| |_| |
|_____| \___/ |_| \_\____/"""


def preferences(ident, change=None, value=None):
    """Store display choices per verified account without advancing the game."""
    path = ra.data_path(PREFS_FILE)
    with ra.locked('lord_display'):
        prefs = ra.load_json(path, {})
        if not isinstance(prefs, dict):
            prefs = {}
        current = prefs.get(ident, {})
        if not isinstance(current, dict):
            current = {}
        if change in ('art', 'color') and value in ('on', 'off'):
            now = time.time()
            if now - current.get('updated', 0) >= 0.25:
                current[change] = value
                current['updated'] = now
                prefs[ident] = current
                ra.save_json(path, prefs)
        return {'art': current.get('art', 'on'), 'color': current.get('color', 'on')}


def screen_cells(text):
    """Render common ANSI screen commands into bounded rows of character cells."""
    rows = [[]]
    x = y = 0
    fg = bg = None
    bright = False
    text = str(text)[-12000:]

    def params(raw):
        if '?' in raw:
            return []
        try:
            return [int(item) if item else 0 for item in raw.split(';')]
        except ValueError:
            return []

    i = 0
    while i < len(text):
        char = text[i]
        if char == '\x1b':
            match = CSI.match(text, i)
            if match:
                nums, _, cmd = match.groups()
                values = params(nums)
                n = (values[0] if values else 0) or 1
                if cmd == 'm':
                    for code in (values or [0]):
                        if code == 0: fg, bg, bright = None, None, False
                        elif code == 1: bright = True
                        elif code == 22: bright = False
                        elif 30 <= code <= 37: fg = code - 30
                        elif code == 39: fg = None
                        elif 40 <= code <= 47: bg = code - 40
                        elif code == 49: bg = None
                        elif 90 <= code <= 97: fg = code - 90 + 8
                        elif 100 <= code <= 107: bg = code - 100 + 8
                elif cmd == 'C': x = min(119, x + n)
                elif cmd == 'D': x = max(0, x - n)
                elif cmd == 'A': y = max(0, y - n)
                elif cmd == 'B': y = min(159, y + n)
                elif cmd in ('H', 'f'):
                    y = min(159, max(0, ((values[0] if values else 0) or 1) - 1))
                    x = min(119, max(0, ((values[1] if len(values) > 1 else 0) or 1) - 1))
                elif cmd == 'J' and values and values[0] == 2:
                    rows, x, y = [[]], 0, 0
                elif cmd == 'K' and y < len(rows):
                    rows[y] = rows[y][:x]
                i = match.end()
                continue
            # Discard unsupported escape controls, including OSC sequences.
            match = ANSI.match(text, i)
            i = match.end() if match else i + 1
            continue
        if char == '\r': x = 0
        elif char == '\n': y, x = min(159, y + 1), 0
        elif char == '\b': x = max(0, x - 1)
        elif char == '\t': x = min(119, (x // 8 + 1) * 8)
        elif ord(char) >= 32 and ord(char) != 127:
            while len(rows) <= y: rows.append([])
            row = rows[y]
            while len(row) <= x: row.append((' ', None, None))
            color = fg + 8 if fg is not None and fg < 8 and bright else fg
            row[x] = (char, color, bg)
            x = min(119, x + 1)
        i += 1
    return rows


def paint(cells, color, backgrounds=False):
    """Escape text and translate supported ANSI colors to Micron."""
    parts, active, chunk = ['`f`b'], (None, None), ''
    for ch, fg, bg in cells:
        style = (fg, bg if backgrounds else None) if color else (None, None)
        if style != active:
            if chunk: parts.append(ra.esc(chunk)); chunk = ''
            if style[0] != active[0]: parts.append('`F' + PALETTE[style[0]] if style[0] is not None else '`f')
            if style[1] != active[1]: parts.append('`B' + PALETTE[style[1]] if style[1] is not None else '`b')
            active = style
        chunk += ch
    if chunk: parts.append(ra.esc(chunk))
    parts.append('`f`b')
    return ''.join(parts)


def option_matches(plain, keys):
    """Find printed menu keys in the formats used by the bundled games."""
    pattern = r'\(([^()]{1,20})\)(?=\s*\S)|\[([A-Za-z0-9])\](?=\S)|^\s*([A-Za-z0-9])(?:\s*-\s+|\.\s+)'
    return [match for match in re.finditer(pattern, plain)
            if next(group for group in match.groups() if group is not None).upper() in keys]


def option_key(match):
    return next(group for group in match.groups() if group is not None).upper()


def game_text(text, art=False, color=False, options=(), revision=-1, session=''):
    """Render escaped output and turn original menu choices into page links."""
    rows = []
    keys = {opt['key'].upper(): opt['key'] for opt in options
            if isinstance(opt.get('key'), str) and 1 <= len(opt['key']) <= 20 and opt['key'].isprintable()}
    screen = screen_cells(text)
    has_graphics = any(sum(ch in ART_CHARS for ch, _, _ in row) >= 3 for row in screen)
    previous_physical = ''
    for row in screen:
        while row and row[-1][0] == ' ' and row[-1][2] is None:
            row.pop()
        graphic_count = sum(ch in ART_CHARS for ch, _, _ in row)
        if not art and graphic_count and (graphic_count >= 3 or not any(ch.isalnum() for ch, _, _ in row)):
            continue
        plain = ''.join(ch for ch, _, _ in row)
        if plain.strip().lower() in ('<more>', '<pause>') and any(opt.get('key') in ('\r', 'any') for opt in options):
            continue
        # The engine word-wraps at 32 terminal columns, including matching
        # left/right indents. Rejoin obvious continuations before linkifying so
        # clients can wrap complete paragraphs and menu labels themselves.
        indent = len(plain) - len(plain.lstrip(' '))
        if not has_graphics and rows and plain.strip():
            prev_row, prev, prev_matches = rows[-1]
            prev_indent = len(previous_physical) - len(previous_physical.lstrip(' '))
            first = plain.strip().split()[0]
            # LDY scripts can embed their own indent; their wrapped
            # continuation starts at column zero and uses all 32 columns.
            boundary = 32 if indent == 0 else 32 - indent
            compatible_indent = indent == prev_indent or (indent == 0 and prev_indent > 0)
            continuation = (compatible_indent and not option_matches(plain, keys)
                            and len(previous_physical.strip()) > 10
                            and first[0].isalnum() and not previous_physical.rstrip().endswith(('.', '!', '?', ':'))
                            and len(previous_physical.rstrip()) <= boundary
                            and len(previous_physical.rstrip()) + 1 + len(first) > boundary)
            if continuation:
                while prev_row and prev_row[-1][0] == ' ': prev_row.pop()
                prev_row.append((' ', None, None))
                prev_row.extend(row[indent:])
                plain = ''.join(ch for ch, _, _ in prev_row)
                matches = option_matches(plain, keys)
                rows[-1] = (prev_row, plain, matches)
                previous_physical = ''.join(ch for ch, _, _ in row)
                continue
        matches = option_matches(plain, keys)
        rows.append((row, plain, matches))
        previous_physical = plain
    while rows and not rows[0][1].strip(): rows.pop(0)
    while rows and not rows[-1][1].strip(): rows.pop()
    if not rows: return '', set()
    # The terminal engine echoes a selected key on its own line before the
    # resulting description. On a page the selected link already supplies it.
    if (len(rows) >= 3 and re.fullmatch(r'[A-Za-z0-9]', rows[0][1].strip())
            and not rows[1][1].strip()):
        following = next((plain.strip() for _, plain, _ in rows[2:] if plain.strip()), '')
        if len(re.findall(r'[A-Za-z]', following)) >= 10:
            rows.pop(0)
            while rows and not rows[0][1].strip(): rows.pop(0)

    # Literal blocks preserve monochrome artwork when there are no links.
    has_art = any(sum(ch in ART_CHARS for ch, _, _ in row) >= 3 for row, _, _ in rows)
    if not color and has_art and not any(matches for _, _, matches in rows):
        lines = [plain for _, plain, _ in rows]
        limit = 22000 if art else 8000
        while sum(len(line) for line in lines) > limit and len(lines) > 1: lines.pop(0)
        return ra.literal('\n'.join(lines)), set()

    lines = []
    for row, plain, matches in rows:
        if not has_art and plain.startswith('  '):
            row, plain = row[2:], plain[2:]
            matches = option_matches(plain, keys)
        # MeshChatX makes background-colored spans indivisible; preserve them
        # on artwork rows while allowing ordinary text to wrap naturally.
        backgrounds = art and sum(ch in ART_CHARS for ch, _, _ in row) >= 3
        if not matches:
            lines.append((paint(row, color, backgrounds), set()))
            continue
        parts, seen, cursor = [], set(), 0
        for index, match in enumerate(matches):
            if match.start() > cursor:
                parts.append(paint(row[cursor:match.start()], color, backgrounds))
            end = matches[index + 1].start() if index + 1 < len(matches) else len(row)
            label_end = end
            # A prompt such as "[C] :" after the last choice is not part of
            # the link. A closing bracket inside a Micron label ends the link
            # early in clients, so keep any bracketed suffix as plain text.
            bracket = plain.find(']', match.end(), label_end)
            if bracket != -1:
                opening = plain.rfind('[', match.end(), bracket)
                label_end = opening if opening != -1 else bracket
            while label_end > match.end() and plain[label_end - 1] == ' ':
                label_end -= 1
            key = keys[option_key(match)]
            label = plain[match.start():label_end]
            # Micron cannot include ']' in a link label; retain the shortcut
            # using parentheses for source menus such as [G]o.
            if match.group(2):
                label = '(' + match.group(2) + ')' + label[3:]
            parts.append(ra.link(label, 'lord', op='step', rev=revision,
                                 sid=session, choice=ra.quote(key)))
            if label_end < end: parts.append(paint(row[label_end:end], color, backgrounds))
            seen.add(key.upper())
            cursor = end
        lines.append((''.join(parts), seen))
    limit = 22000 if art else 8000
    while sum(len(line) for line, _ in lines) > limit and len(lines) > 1: lines.pop(0)
    return '\n'.join(line for line, _ in lines), set().union(*(seen for _, seen in lines))


def display_links(prefs, where):
    return [ra.link('Art off' if prefs['art'] == 'on' else 'Art on', 'lord',
                    op='display', where=where, setting='art', value='off' if prefs['art'] == 'on' else 'on'),
            ra.link('Use B&W' if prefs['color'] == 'on' else 'Use color', 'lord',
                    op='display', where=where, setting='color', value='off' if prefs['color'] == 'on' else 'on')]


def footer(prefs, where):
    return ra.nav('  '.join(display_links(prefs, where)))


def landing(prefs):
    out = [ra.heading('Legend of the Red Dragon')]
    if prefs['art'] == 'on':
        if prefs['color'] == 'on':
            colors = ('f87', 'f87', 'fb5', 'f77', 'fb5')
            out += ['', '\n'.join(ra.color(line, colors[i]) for i, line in enumerate(LOGO.splitlines()))]
        else:
            out += ['', ra.literal(LOGO)]
    out += ['', 'A BBS door game of dragons,', 'adventure, and other players.',
            'Test game: progress may reset.', '',
            ra.link('Enter / resume game', 'lord', op='play'), '']
    return '\n'.join(out + [footer(prefs, 'home')])


def skip_initial_screens(ident, state):
    """Skip the engine's terminal title only for an untouched new session."""
    pending = state.get('pending') or {}
    opts = pending.get('options') or []
    if state.get('revision') != 1 or len(opts) != 1 or opts[0].get('key') not in ('\r', 'any'):
        return state
    for _ in range(12):
        pending = state.get('pending') or {}
        opts = pending.get('options') or []
        if len(opts) != 1 or opts[0].get('key') not in ('\r', 'any'):
            break
        time.sleep(0.3)  # Respect the bridge's per-identity action limit.
        next_state = request({'op': 'step', 'identity': ident, 'session': state.get('session', ''),
                              'revision': state.get('revision', -1), 'input': '\r'})
        if next_state.get('error'):
            return next_state
        state = next_state
    return state


def skip_empty_pauses(ident, state):
    """Advance automatic pauses that contain no content to show the player."""
    for _ in range(5):
        if state.get('error') or state.get('ended'):
            break
        pending = state.get('pending') or {}
        options = pending.get('options') or []
        if (pending.get('kind') != 'key' or len(options) != 1
                or options[0].get('key') not in ('\r', 'any')):
            break
        rows = screen_cells(state.get('text', ''))
        content = '\n'.join(''.join(ch for ch, _, _ in row) for row in rows)
        if re.sub(r'(?i)<(?:more|pause)>', '', content).strip():
            break
        time.sleep(0.3)  # Respect the bridge's per-identity action limit.
        state = request({'op': 'step', 'identity': ident, 'session': state.get('session', ''),
                         'revision': state.get('revision', -1), 'input': '\r'})
    return state


def render():
    ident = ra.identity()
    out = [ra.heading('Legend of the Red Dragon'), 'Test game: progress may reset.']
    if not ident:
        return '\n'.join(out + ['Identify to the node to play.', ra.nav()])
    op = ra.arg('op', 'home')
    show_command = op == 'command'
    prefs = preferences(ident, ra.arg('setting') if op == 'display' else None, ra.arg('value'))
    if op == 'home' or (op == 'display' and ra.arg('where') != 'game'):
        return landing(prefs)
    playing = op == 'play'
    if op in ('display', 'command', 'play'):
        op = 'open'
    if op not in ('open', 'step', 'close'):
        op = 'open'
    payload = {'op': op, 'identity': ident}
    if op in ('step', 'close'):
        payload['session'] = ra.var('sid')
    if op == 'step':
        choice = ra.unquote(ra.var('choice'))
        answer = ra.field('answer')
        payload['input'] = ('\r' if choice == '__enter__' or (not choice and not answer and ra.var('empty_enter') == '1')
                            else choice if choice else answer)
        payload['revision'] = ra.int_var('rev', -1)
    try:
        state = request(payload)
        if playing and prefs['art'] != 'on':
            state = skip_initial_screens(ident, state)
        if op == 'step':
            state = skip_empty_pauses(ident, state)
    except (OSError, ValueError, json.JSONDecodeError):
        return '\n'.join(out + [ra.color('The game service is unavailable. Try again later.', ra.C_WARN), ra.nav()])
    if state.get('error'):
        out += [ra.color(state['error'], ra.C_WARN), '']
    if state.get('closed'):
        return '\n'.join(out + ['Session closed.', ra.link('Game menu', 'lord'), ra.nav()])
    pending = state.get('pending')
    revision = state.get('revision', -1)
    session = state.get('session', '')
    options = (pending or {}).get('options', [])[:24]
    inline_options = options if pending else []
    text, used = game_text(state.get('text', ''), prefs['art'] == 'on', prefs['color'] == 'on',
                           inline_options, revision, session)
    if text:
        out.append(text)
    if pending:
        has_continue = any(opt.get('key') in ('\r', 'any') for opt in options)
        for opt in options:
            key = opt.get('key', '')
            label = opt.get('label', '')
            if isinstance(key, str) and isinstance(label, str) and key and len(key) <= 20 and key.upper() not in used:
                choice = '__enter__' if key in ('\r', 'any') else ra.quote(key)
                out.append(ra.link(label[:32], 'lord', op='step', rev=revision, sid=session, choice=choice))
        if pending.get('kind') == 'line' or not options or show_command or not (len(options) == 1 and has_continue):
            key_input = pending.get('kind') == 'key'
            args = {'op': 'step', 'rev': revision, 'sid': session}
            if key_input:
                args['empty_enter'] = 1
            field = ra.input_field('answer', min(max(pending.get('max', 1), 1), 40))
            submit = ra.submit('Send', 'lord', 'answer', **args)
            out += ['', 'Command (blank = Enter):' if key_input else 'Answer:']
            out += [field + ' ' + submit] if key_input else [field, submit]
    elif state.get('ended'):
        out.append(ra.link('Game menu', 'lord'))
    else:
        out += ['The game is loading.', ra.link('Refresh', 'lord', op='play')]
    return '\n'.join(out + [footer(prefs, 'game')])


if __name__ == '__main__':
    ra.run(render)
