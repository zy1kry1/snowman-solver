"""Snowman's Lottery solver: the Python twin of src/solver.js.

Same rules, same cell codes, same heuristic and tie-breaks, so both give the same
answers (tests/test_solver.py checks that on shared positions). Only the bookkeeping
differs: a set of layouts is one big integer with a bit per layout, which is what
makes plain Python fast enough.

A card is a list of 30 codes: 0 = closed, otherwise 1 + item * 3 + border.
"""

import re
from itertools import combinations
from math import comb
from pathlib import Path

ROWS = 5
COLS = 6
CELLS = ROWS * COLS
CASES = 4
ITEMS = ('common', 'red', 'case')
BORDERS = ('gray', 'red', 'orange')
COMMON, RED, CASE = range(3)
GRAY_BORDER, RED_BORDER, ORANGE_BORDER = range(3)
OPENING_LIMIT = 10
GOALS = ('mean', 'limit')


def code_of(item, border):
    return 1 + item * len(BORDERS) + border


def item_of(code):
    return (code - 1) // len(BORDERS)


def border_of(code):
    return (code - 1) % len(BORDERS)


try:
    popcount = int.bit_count  # Python 3.10+
except AttributeError:
    def popcount(x):
        return bin(x).count('1')


def _neighbours(cell):
    row, col = divmod(cell, COLS)
    around = ((row - 1, col), (row + 1, col), (row, col - 1), (row, col + 1))
    return [r * COLS + c for r, c in around if 0 <= r < ROWS and 0 <= c < COLS]


NEIGHBOURS = [_neighbours(c) for c in range(CELLS)]
LAYOUTS = list(combinations(range(CELLS), CASES))


def _layout_sets():
    """For each cell: the layouts where it is a case, and those where it glows orange."""
    case_bits = [bytearray(len(LAYOUTS) // 8 + 1) for _ in range(CELLS)]
    glow_bits = [bytearray(len(LAYOUTS) // 8 + 1) for _ in range(CELLS)]
    for i, layout in enumerate(LAYOUTS):
        byte, bit = i >> 3, 1 << (i & 7)
        for c in layout:
            case_bits[c][byte] |= bit
            for n in NEIGHBOURS[c]:
                glow_bits[n][byte] |= bit
    return ([int.from_bytes(b, 'little') for b in case_bits],
            [int.from_bytes(b, 'little') for b in glow_bits])


CASE_SET, GLOW_SET = _layout_sets()
EVERY = (1 << len(LAYOUTS)) - 1


def _symmetry(flip_rows, flip_cols):
    return [(ROWS - 1 - r if flip_rows else r) * COLS + (COLS - 1 - c if flip_cols else c)
            for r in range(ROWS) for c in range(COLS)]


SYMMETRIES = [_symmetry(k & 1, k & 2) for k in range(4)]  # same order as in solver.js


def matching(cells):
    """The set of layouts that fit what the opened cells say about cases."""
    alive = EVERY
    for c, code in enumerate(cells):
        if code:
            alive &= CASE_SET[c] if item_of(code) == CASE else ~CASE_SET[c]
            alive &= GLOW_SET[c] if border_of(code) == ORANGE_BORDER else ~GLOW_SET[c]
    return alive


def red_placements(cells, total=None):
    """Ways to place the hidden red items for any one layout that fits. See src/solver.js."""
    opened = {c for c, code in enumerate(cells) if code}
    reds = {c for c in opened if item_of(cells[c]) == RED}
    no_border = {c for c in opened if border_of(cells[c]) == GRAY_BORDER}
    near_gray = {n for c in no_border for n in NEIGHBOURS[c]}
    if reds & near_gray:
        return 0
    free = {c for c in range(CELLS) if c not in opened and c not in near_gray}
    hidden_cases = CASES - sum(1 for c in opened if item_of(cells[c]) == CASE)
    needs = [{n for n in NEIGHBOURS[c] if n in free} for c in sorted(opened)
             if border_of(cells[c]) == RED_BORDER and not reds.intersection(NEIGHBOURS[c])]

    def choose(n):
        if n < 0:
            return 0
        if total is None:
            return 2 ** n
        k = total - len(reds)
        return comb(n, k) if 0 <= k <= n else 0

    def walk(i, blocked, sign):
        if i == len(needs):
            return sign * choose(len(free - blocked) - hidden_cases)
        return walk(i + 1, blocked, sign) + walk(i + 1, blocked | needs[i], -sign)

    return max(0, walk(0, frozenset(), 1))


class Position:
    """status is 'open', 'done' or 'conflict'; case_count[c] / layouts is the case chance."""

    def __init__(self, cells, red_items=None):
        self.cells = list(cells)
        self.opened = sum(1 for code in cells if code)
        self.found = sum(1 for code in cells if code and item_of(code) == CASE)
        self.alive = matching(cells)
        self.layouts = popcount(self.alive)
        if not self.layouts or not red_placements(cells, red_items):
            self.status, self.layouts, self.case_count = 'conflict', 0, [0] * CELLS
            return
        self.status = 'done' if self.found == CASES else 'open'
        self.case_count = [popcount(self.alive & s) for s in CASE_SET]


class _View:
    """The layouts of one position, renumbered 0..n-1 so that the sets stay small."""

    def __init__(self, alive):
        n = popcount(alive)
        if n == len(LAYOUTS):
            self.case, self.glow = CASE_SET, GLOW_SET
        else:
            case = [0] * CELLS
            glow = [0] * CELLS
            at = 0
            rest = alive
            while rest:
                low = rest & -rest
                layout = LAYOUTS[low.bit_length() - 1]
                for c in layout:
                    case[c] |= 1 << at
                for c in {n2 for c in layout for n2 in NEIGHBOURS[c]}:
                    glow[c] |= 1 << at
                at += 1
                rest ^= low
            self.case, self.glow = case, glow
        self.all = (1 << n) - 1
        self.n = n

    def ranked(self, alive, n, closed):
        """(badness, cell) for every useful cell; badness None marks a certain case."""
        out = []
        for c in closed:
            with_case = alive & self.case[c]
            cases = popcount(with_case)
            if cases == n:
                return [(None, c)]
            glows = popcount(alive & self.glow[c])
            if cases == 0 and (glows == 0 or glows == n):
                continue
            both = popcount(with_case & self.glow[c])
            case_only, glow_only = cases - both, glows - both
            none = n - both - case_only - glow_only
            share = (both * both + case_only * case_only + glow_only * glow_only + none * none) / (n * n)
            out.append(((1 - cases / n) * (share * share), c))
        return out

    def split(self, alive, c):
        plain, cased = alive & ~self.case[c], alive & self.case[c]
        glow = self.glow[c]
        return plain & ~glow, plain & glow, cased & ~glow, cased & glow

    def play_out(self, alive, closed, cases_left, depth, hist):
        if not alive:
            return
        n = popcount(alive)
        if n == 1 or cases_left == 0:
            hist[depth + cases_left] += n
            return
        cell = min(self.ranked(alive, n, closed), key=lambda pair: -1 if pair[0] is None else pair[0])[1]
        rest = [c for c in closed if c != cell]
        for k, part in enumerate(self.split(alive, cell)):
            self.play_out(part, rest, cases_left - (k >> 1), depth + 1, hist)


def summarize(hist, spent):
    n = sum(hist)
    return {
        'mean': sum(h * d for d, h in enumerate(hist)) / n,
        'in_limit': sum(h for d, h in enumerate(hist) if spent + d <= OPENING_LIMIT) / n,
        'worst': max(d for d, h in enumerate(hist) if h),
    }


def score(result, goal):
    return (1 - result['in_limit']) * 1e4 + result['mean'] if goal == 'limit' else result['mean']


# --- Opening book -------------------------------------------------------------------

BOOK_FILE = Path(__file__).resolve().parent / 'src' / 'book.js'
BOOK_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcd'


def load_book(goal, path=BOOK_FILE):
    """Decision tree as {'cell': [...], 'child': [[4], ...]}, or None without the book file."""
    try:
        letters = re.search(goal + r": \(\) => unpack\('(\w+)'\)", path.read_text(encoding='utf-8')).group(1)
    except (OSError, AttributeError):
        return None
    moves = [BOOK_LETTERS.index(ch) for ch in letters]
    cell, child = [], []
    used = 0

    def visit(view, alive, closed, cases_left):
        nonlocal used
        if not alive or cases_left == 0:
            return -1
        if view is full and popcount(alive) < 600:
            view = _View(alive)  # a small branch: stop dragging 27,405 bits around
            alive = view.all
        # Forced moves are not stored in the book.
        move = next((c for c in closed if alive & view.case[c] == alive), None)
        if move is None:
            move = moves[used]
            used += 1
        node = len(cell)
        cell.append(move)
        child.append([-1] * 4)
        rest = [c for c in closed if c != move]
        for k, part in enumerate(view.split(alive, move)):
            child[node][k] = visit(view, part, rest, cases_left - (k >> 1))
        return node

    full = _View(EVERY)
    visit(full, EVERY, list(range(CELLS)), CASES)
    if used != len(moves):
        raise ValueError('The opening book does not match the rules')
    return {'cell': cell, 'child': child}


def find_in_book(book, cells):
    opened = sum(1 for code in cells if code)
    for mirror in SYMMETRIES:
        node = used = 0
        while node >= 0:
            code = cells[mirror[book['cell'][node]]]
            if not code:
                break
            used += 1
            node = book['child'][node][(2 if item_of(code) == CASE else 0) + (border_of(code) == ORANGE_BORDER)]
        if node >= 0 and used == opened:
            return node, mirror
    return None


def _play_book(book, node, mirror, view):
    hist = [0] * (CELLS + 1)

    def walk(at, alive, depth):
        if not alive:
            return
        if at < 0:
            hist[depth] += popcount(alive)
            return
        for k, part in enumerate(view.split(alive, mirror[book['cell'][at]])):
            walk(book['child'][at][k], part, depth + 1)

    walk(node, view.all, 0)
    return hist


# --- Recommendation -------------------------------------------------------------------

def search(position, goal='mean', book=None):
    """Yield better and better answers for an open position: dicts with cell, source, mean,
    in_limit, worst. The first one comes quickly; stop whenever you like."""
    closed = [c for c in range(CELLS) if not position.cells[c]]
    view = _View(position.alive)
    left = CASES - position.found
    certain = next((c for c in closed if position.case_count[c] == position.layouts), None)

    place = find_in_book(book, position.cells) if book else None
    if place:
        node, mirror = place
        cell = certain if certain is not None else mirror[book['cell'][node]]
        yield {'cell': cell, 'source': 'certain' if certain is not None else 'book',
               **summarize(_play_book(book, node, mirror, view), position.opened)}
        return

    def evaluate(cell):
        hist = [0] * (CELLS + 1)
        rest = [c for c in closed if c != cell]
        for k, part in enumerate(view.split(view.all, cell)):
            view.play_out(part, rest, left - (k >> 1), 1, hist)
        return summarize(hist, position.opened)

    if certain is not None:
        yield {'cell': certain, 'source': 'certain', **evaluate(certain)}
        return
    best = None
    for _, cell in sorted(view.ranked(view.all, view.n, closed)):
        found = {'cell': cell, 'source': 'search', **evaluate(cell)}
        if best is None or score(found, goal) < score(best, goal) - 1e-9:
            best = found
        yield best


def recommend(cells, goal='mean', book=None, red_items=None):
    """The final answer of search(), or None when the card is finished or contradictory."""
    position = Position(cells, red_items)
    best = None
    if position.status == 'open':
        for best in search(position, goal, book):
            pass
    return best
