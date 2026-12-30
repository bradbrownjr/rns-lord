#!/usr/bin/env python3
"""Experimental NomadNet client for the local LoRD bridge.

Version: 1.7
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

VERSION = '1.7'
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


# ANSI's eight normal and bright colors, translated to Micron's RGB palette.
PALETTE = ('000', 'a00', '0a0', 'aa0', '00a', 'a0a', '0aa', 'aaa',
           '555', 'f55', '5f5', 'ff5', '55f', 'f5f', '5ff', 'fff')
CSI = re.compile(r'\x1b\[([0-9;?]*)([ -/]*)([@-~])')
PREFS_FILE = 'lord_display.json'
PREF_VALUES = {'art': ('on', 'off'), 'color': ('on', 'off'), 'layout': ('wide', 'narrow')}
NARROW = 38          # Narrow layout width, for phones and clients that do not wrap.
JOIN_MIN = 40        # A row at least this wide may continue on the next row.
LINK_PAGE = 'lord'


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
        if change in PREF_VALUES and value in PREF_VALUES[change]:
            now = time.time()
            if now - current.get('updated', 0) >= 0.25:
                current[change] = value
                current['updated'] = now
                prefs[ident] = current
                ra.save_json(path, prefs)
    layout = current.get('layout') if current.get('layout') in PREF_VALUES['layout'] else 'wide'
    # 80-column artwork does not fit a narrow screen, so it starts hidden there.
    art = current.get('art') if current.get('art') in ('on', 'off') else ('off' if layout == 'narrow' else 'on')
    color = current.get('color') if current.get('color') in ('on', 'off') else 'on'
    return {'art': art, 'color': color, 'layout': layout}


MAX_X, MAX_Y = 999, 159


def screen_cells(text):
    """Render common ANSI screen commands into bounded rows of character cells.

    The engine does not wrap prose for pages, so a row may be a whole paragraph.
    """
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
                elif cmd == 'C': x = min(MAX_X, x + n)
                elif cmd == 'D': x = max(0, x - n)
                elif cmd == 'A': y = max(0, y - n)
                elif cmd == 'B': y = min(MAX_Y, y + n)
                elif cmd in ('H', 'f'):
                    y = min(MAX_Y, max(0, ((values[0] if values else 0) or 1) - 1))
                    x = min(MAX_X, max(0, ((values[1] if len(values) > 1 else 0) or 1) - 1))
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
        elif char == '\n': y, x = min(MAX_Y, y + 1), 0
        elif char == '\b': x = max(0, x - 1)
        elif char == '\t': x = min(MAX_X, (x // 8 + 1) * 8)
        elif ord(char) >= 32 and ord(char) != 127:
            while len(rows) <= y: rows.append([])
            row = rows[y]
            while len(row) <= x: row.append((' ', None, None))
            color = fg + 8 if fg is not None and fg < 8 and bright else fg
            row[x] = (char, color, bg)
            x = min(MAX_X, x + 1)
        i += 1
    return rows


# ------------------------------------------------------------ row model ---

def is_glyph(ch):
    """Box-drawing, block and shade characters used by the ANSI artwork."""
    return '─' <= ch <= '▟' or ch == '■'


def plain(cells):
    return ''.join(ch for ch, _, _ in cells)


def indent_of(cells):
    text = plain(cells)
    return len(text) - len(text.lstrip(' '))


def is_art(cells):
    """Three or more art glyphs, or glyphs with no letters or digits."""
    glyphs = sum(is_glyph(ch) for ch, _, _ in cells)
    return glyphs >= 3 or (glyphs > 0 and not any(ch.isalnum() for ch, _, _ in cells))


def art_text(cells):
    """With artwork off, keep words drawn into an art row, such as a location title."""
    words = re.sub(r'\s+', ' ', ''.join(' ' if is_glyph(ch) else ch for ch, _, _ in cells)).strip()
    if not re.search(r'[A-Za-z]{3}', words):
        return None
    start = next(i for i, (ch, _, _) in enumerate(cells) if not is_glyph(ch) and ch != ' ')
    fg = cells[start][1]
    return [(' ', None, None)] * 2 + [(ch, fg, None) for ch in words]


COLUMN_GAP = re.compile(r'\S( {3,})(?=\S)')
DIVIDER = re.compile(r'[-=*~_ ]{10,}')


def has_column_gap(text):
    return COLUMN_GAP.search(text.strip()) is not None


def option_matches(text, keys):
    """Find printed menu keys in the formats used by the bundled games.

    (K)ey and (10) labels, [G]o labels (a letter must follow, so a default
    such as "[E]:" stays a plain prompt), and "A - " or "A. " list items.
    """
    pattern = r'\(([^()]{1,20})\)(?=\s*\S)|\[([A-Za-z0-9])\](?=[A-Za-z])|^\s*([A-Za-z0-9])(?:\s*-\s+|\.\s+)'
    return [match for match in re.finditer(pattern, text)
            if next(group for group in match.groups() if group is not None).upper() in keys]


def option_key(match):
    return next(group for group in match.groups() if group is not None).upper()


def joins(prev, row, keys):
    """True when row continues the prose paragraph in prev.

    LORD's text files and scripts hard-wrap prose before column 80. A row
    continues the one above when both are plain text at the same indent, the
    one above is at least JOIN_MIN columns wide, neither is a menu choice, a
    divider or a column layout, and the row starts with a letter, digit or quote.
    """
    a, b = plain(prev['cells']), plain(row['cells'])
    return bool(prev['kind'] == row['kind'] == 'text' and len(a.rstrip()) >= JOIN_MIN and b.strip()
            and indent_of(prev['cells']) == indent_of(row['cells'])
            and (b.strip()[0].isalnum() or b.strip()[0] in '"\'')
            and not DIVIDER.fullmatch(a.strip()) and not DIVIDER.fullmatch(b.strip())
            and not has_column_gap(a) and not has_column_gap(b)
            and not option_matches(a, keys) and not option_matches(b, keys))


def screen_rows(text, art, continues, keys):
    """Turn engine output into rows: blank, art (kept as drawn) or text."""
    rows = []
    for cells in screen_cells(text):
        while cells and cells[-1][0] == ' ' and cells[-1][2] is None:
            cells.pop()
        if not plain(cells).strip():
            rows.append({'kind': 'blank', 'cells': []})
            continue
        if continues and plain(cells).strip().lower() in ('<more>', '<pause>'):
            continue
        if is_art(cells):
            if art:
                rows.append({'kind': 'art', 'cells': cells})
            else:
                words = art_text(cells)
                if words:
                    rows.append({'kind': 'text', 'cells': words})
            continue
        # Backgrounds are kept for artwork only: MeshChatX cannot wrap inside
        # a background-colored span, and the page itself is already black.
        rows.append({'kind': 'text', 'cells': [(ch, fg, None) for ch, fg, _ in cells]})
    while rows and rows[0]['kind'] == 'blank': rows.pop(0)
    while rows and rows[-1]['kind'] == 'blank': rows.pop()
    # The engine echoes a pressed key on its own row; the link already said it.
    if len(rows) > 1 and rows[0]['kind'] == 'text' and len(plain(rows[0]['cells']).strip()) == 1:
        rows.pop(0)
        while rows and rows[0]['kind'] == 'blank': rows.pop(0)

    # Blank rows inside a picture stay; elsewhere one blank row separates.
    kinds = [row['kind'] for row in rows if row['kind'] != 'blank']
    out = []
    seen = 0
    for row in rows:
        if row['kind'] != 'blank':
            seen += 1
        inside = (row['kind'] == 'blank' and 0 < seen < len(kinds)
                  and kinds[seen - 1] == kinds[seen] == 'art')
        if row['kind'] == 'blank' and not inside:
            if out and out[-1]['kind'] == 'blank':
                continue
        elif out and joins(out[-1], row, keys):
            prev = out[-1]['cells']
            while prev and prev[-1][0] == ' ': prev.pop()
            prev.append((' ', None, None))
            prev.extend(row['cells'][indent_of(row['cells']):])
            continue
        out.append({'kind': 'art' if inside else row['kind'], 'cells': list(row['cells'])})
    return out


def pad_art(rows, color):
    """Give each picture equal-width rows and, in color, a black cell background."""
    i = 0
    while i < len(rows):
        if rows[i]['kind'] != 'art':
            i += 1
            continue
        j = i
        while j < len(rows) and rows[j]['kind'] == 'art':
            j += 1
        width = max(len(row['cells']) for row in rows[i:j])
        for row in rows[i:j]:
            cells = row['cells'] + [(' ', None, None)] * (width - len(row['cells']))
            row['cells'] = [(ch, fg, 0 if bg is None else bg) for ch, fg, bg in cells] if color else cells
        i = j
    return rows


def narrow_rows(rows):
    """Fit the 80-column layout to NARROW columns, except artwork.

    The engine's 2-column margin goes, lines centered for 80 columns are
    left-aligned, dividers are shortened, and a two-column row (a gap of 3+
    spaces from before column 40 to column 30 or later) becomes two rows.
    """
    out = []
    for row in rows:
        if row['kind'] != 'text':
            out.append(row)
            continue
        cells = row['cells']
        text = plain(cells)
        indent = indent_of(cells)
        keep = indent - 2 if indent <= 6 else 0
        keep = max(keep, 0)
        if DIVIDER.fullmatch(text.strip()):
            out.append({'kind': 'text', 'cells': cells[indent:indent + NARROW]})
            continue
        parts = [cells]
        for gap in COLUMN_GAP.finditer(text):
            if gap.start(1) < 40 and gap.end(1) >= 30 and gap.start(1) > indent:
                parts = [cells[:gap.start(1)], cells[gap.end(1):]]
                break
        for part in parts:
            body = part[indent_of(part):]
            out.append({'kind': 'text', 'cells': [(' ', None, None)] * keep + body})
    return out


def wrap_ranges(text, width):
    """Word-wrap text to width; continuation lines keep the indent."""
    indent = len(text) - len(text.lstrip(' '))
    if len(text) <= width or indent >= width // 2:
        return [(0, len(text), 0)]
    ranges, start, lead = [], 0, 0
    while len(text) - start + lead > width:
        limit = start + width - lead
        cut = text.rfind(' ', start + 1 if lead else indent + 1, limit + 1)
        if cut <= start:
            cut = limit
        ranges.append((start, cut, lead))
        start = cut
        while start < len(text) and text[start] == ' ':
            start += 1
        lead = indent
    if start < len(text):
        ranges.append((start, len(text), lead))
    return ranges


def link_spans(cells, keys):
    """(start, end, key) for each menu choice printed in the row."""
    text = plain(cells)
    matches = option_matches(text, keys)
    spans = []
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        # A prompt such as "[C] :" after the last choice is not part of it.
        bracket = text.find(']', match.end(), end)
        if bracket != -1:
            opening = text.rfind('[', match.end(), bracket)
            end = opening if opening != -1 else bracket
        while end > match.end() and text[end - 1] == ' ':
            end -= 1
        spans.append((match.start(), end, keys[option_key(match)]))
    return spans


def link_target(revision, session, choice):
    return ':/page/{}.mu`op=step|rev={}|sid={}|choice={}'.format(LINK_PAGE, revision, session, choice)


def micron_row(cells, spans, color, target):
    """Micron for one row of cells; spans become underlined links in their own color."""
    out, state = ['`f'], [None, None]

    def style(fg, bg):
        fg, bg = (fg, bg) if color else (None, None)
        if fg != state[0]: out.append('`F' + PALETTE[fg] if fg is not None else '`f')
        if bg != state[1]: out.append('`B' + PALETTE[bg] if bg is not None else '`b')
        state[0], state[1] = fg, bg

    pos = 0
    for start, end, key in sorted(spans) + [(len(cells), len(cells), None)]:
        chunk = ''
        for ch, fg, bg in cells[pos:start]:
            if (fg if color else None, bg if color else None) != tuple(state):
                if chunk: out.append(ra.esc(chunk)); chunk = ''
                style(fg, bg)
            chunk += ch
        if chunk: out.append(ra.esc(chunk))
        if key is None:
            break
        label = cells[start:end]
        shown = [fg for ch, fg, _ in label if ch != ' ']
        style(max(set(shown), key=shown.count) if shown else None, label[0][2] if label else None)
        text = plain(label).replace('[', '(').replace(']', ')')
        out.append('`_`[{}`{}]`_'.format(ra.esc(text), target(key)))
        pos = end
    if state[0] is not None: out.append('`f')
    if state[1] is not None: out.append('`b')
    return ''.join(out)


def game_text(text, prefs, options=(), revision=-1, session='', continues=None):
    """Render engine output as Micron and turn printed menu choices into links."""
    art, color, narrow = prefs['art'] == 'on', prefs['color'] == 'on', prefs['layout'] == 'narrow'
    keys = {opt['key'].upper(): opt['key'] for opt in options
            if isinstance(opt.get('key'), str) and 1 <= len(opt['key']) <= 20 and opt['key'].isprintable()}
    if continues is None:
        continues = any(opt.get('key') in ('\r', 'any') for opt in options)
    rows = pad_art(screen_rows(text, art, continues, keys), color)
    if narrow:
        rows = narrow_rows(rows)

    def target(key):
        return link_target(revision, session, ra.quote(key))

    lines, used = [], set()
    for row in rows:
        cells = row['cells']
        if not cells or (row['kind'] == 'text' and not plain(cells).strip()):
            lines.append('')
            continue
        spans = link_spans(cells, keys)
        used.update(key.upper() for _, _, key in spans)
        text = plain(cells)
        if not narrow or row['kind'] == 'art':
            lines.append(micron_row(cells, spans, color, target))
            continue
        for start, end, lead in wrap_ranges(text, NARROW):
            part = [(' ', None, None)] * lead + cells[start:end]
            clipped = [(max(s, start) - start + lead, min(e, end) - start + lead, k)
                       for s, e, k in spans if s < end and e > start]
            lines.append(micron_row(part, clipped, color, target))
    limit = 22000 if art else 8000
    while sum(len(line) for line in lines) > limit and len(lines) > 1: lines.pop(0)
    return '\n'.join(lines), used


# ----------------------------------------------------------------- pages ---

def footer(prefs, where, extra=()):
    """One line: display toggles, any page-specific links, and the way back."""
    def toggle(setting, label, value):
        return ra.link(label, LINK_PAGE, op='display', where=where, setting=setting, value=value)
    links = [toggle('art', 'Art off', 'off') if prefs['art'] == 'on' else toggle('art', 'Art on', 'on'),
             toggle('color', 'B&W', 'off') if prefs['color'] == 'on' else toggle('color', 'Color', 'on'),
             toggle('layout', 'Narrow', 'narrow') if prefs['layout'] == 'wide' else toggle('layout', 'Wide', 'wide')]
    return '\n'.join(['', '  '.join(links + list(extra) + [ra.link('Main menu', 'index')])])


def page_header(prefs):
    # LORD draws on black. MeshChat reads these only from the leading "#!" lines.
    return ['#!bg=000', '#!fg=aaa'] if prefs['color'] == 'on' else []


def title_art(prefs):
    """The original title screen from the game's data, when artwork is on."""
    if prefs['art'] != 'on':
        return ''
    try:
        art = request({'op': 'title', 'identity': ra.identity()}).get('text', '')
    except (OSError, ValueError, json.JSONDecodeError):
        return ''
    return game_text(art, prefs, continues=True)[0] if isinstance(art, str) else ''


def landing(prefs):
    out = page_header(prefs) + [ra.heading('Legend of the Red Dragon')]
    art = title_art(prefs)
    if art:
        out += [art, '']
    out += ['A BBS door game of dragons, adventure, and other players. Test game: progress may reset.', '',
            ra.link('Enter / resume game', LINK_PAGE, op='play')]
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
    if not ident:
        return '\n'.join([ra.heading('Legend of the Red Dragon'), 'Identify to the node to play.', ra.nav()])
    op = ra.arg('op', 'home')
    show_command = op == 'command'
    prefs = preferences(ident, ra.arg('setting') if op == 'display' else None, ra.arg('value'))
    if op == 'home' or (op == 'display' and ra.arg('where') != 'game'):
        return landing(prefs)
    out = page_header(prefs)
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
        return '\n'.join(out + [ra.color('The game service is unavailable. Try again later.', ra.C_WARN),
                                footer(prefs, 'game')])
    if state.get('error'):
        out += [ra.color(state['error'], ra.C_WARN), '']
    if state.get('closed'):
        return '\n'.join(out + ['Session closed.', ra.link('Game menu', LINK_PAGE), footer(prefs, 'game')])
    pending = state.get('pending')
    revision = state.get('revision', -1)
    session = state.get('session', '')
    options = (pending or {}).get('options', [])[:24]
    text, used = game_text(state.get('text', ''), prefs, options if pending else [], revision, session)
    if text:
        out.append(text)
    extra = []
    if pending:
        extra_links = []
        for opt in options:
            key = opt.get('key', '')
            label = opt.get('label', '')
            if isinstance(key, str) and isinstance(label, str) and key and len(key) <= 20 and key.upper() not in used:
                choice = '__enter__' if key in ('\r', 'any') else ra.quote(key)
                extra_links.append(ra.link(label[:32], LINK_PAGE, op='step', rev=revision, sid=session, choice=choice))
        if extra_links:
            out += [''] + extra_links
        args = {'op': 'step', 'rev': revision, 'sid': session}
        if pending.get('kind') == 'line':
            width = min(max(pending.get('max', 1), 1), 24 if prefs['layout'] == 'narrow' else 40)
            out += ['', ra.input_field('answer', width) + ' ' + ra.submit('Send', LINK_PAGE, 'answer', **args)]
        elif not options or show_command:
            # Keys that are not printed as choices, such as "?", go through this field.
            # Blank sends Enter.
            args['empty_enter'] = 1
            out += ['', 'Key ' + ra.input_field('answer', 4) + ' ' + ra.submit('Send', LINK_PAGE, 'answer', **args)]
        else:
            extra.append(ra.link('Type key', LINK_PAGE, op='command'))
    elif state.get('ended'):
        out.append(ra.link('Game menu', LINK_PAGE))
    else:
        out += ['The game is loading.', ra.link('Refresh', LINK_PAGE, op='play')]
    return '\n'.join(out + [footer(prefs, 'game', extra)])


if __name__ == '__main__':
    ra.run(render)
