'use strict';
// Solver tests. Run with `node --test tests/`.
// The brute-force checks below use their own geometry (rows and columns, not the
// solver's bit masks), so they test the solver rather than repeat it.

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/solver.js');
const Book = require('../src/book.js');
const CARDS = require('./cards.json');

const ITEM = { g: S.ITEM_COMMON, R: S.ITEM_RED, O: S.ITEM_CASE };
const BORDER = { g: S.BORDER_OF_NONE, R: S.BORDER_OF_RED, O: S.BORDER_OF_CASE };
const at = (row, col) => (row - 1) * S.COLS + (col - 1);

/** Cells array (codes) from a card in cards.json; '.' stays closed. */
function cellsOf(card, keep = () => true) {
  const cells = new Array(S.CELLS).fill(0);
  for (let i = 0; i < S.CELLS; i++) {
    const it = card.items[Math.floor(i / S.COLS)][i % S.COLS];
    const bd = card.borders[Math.floor(i / S.COLS)][i % S.COLS];
    if (it !== '.' && keep(i)) cells[i] = S.codeOf(ITEM[it], BORDER[bd]);
  }
  return cells;
}

function itemsOf(card) {
  return card.items.join('').split('').map((ch) => ITEM[ch]);
}

/** Small deterministic random generator, so failures repeat. */
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function neighbours(i) {
  const r = Math.floor(i / S.COLS);
  const c = i % S.COLS;
  const out = [];
  if (r > 0) out.push(i - S.COLS);
  if (r < S.ROWS - 1) out.push(i + S.COLS);
  if (c > 0) out.push(i - 1);
  if (c < S.COLS - 1) out.push(i + 1);
  return out;
}

/** The border rule, written plainly: the most valuable orthogonal neighbour wins. */
function borderPlain(items, i) {
  const around = neighbours(i).map((j) => items[j]);
  if (around.includes(S.ITEM_CASE)) return S.BORDER_OF_CASE;
  if (around.includes(S.ITEM_RED)) return S.BORDER_OF_RED;
  return S.BORDER_OF_NONE;
}

/** Every case layout as a sorted list of 4 cells. */
const PLAIN_LAYOUTS = [];
for (let a = 0; a < S.CELLS; a++)
  for (let b = a + 1; b < S.CELLS; b++)
    for (let c = b + 1; c < S.CELLS; c++)
      for (let d = c + 1; d < S.CELLS; d++) PLAIN_LAYOUTS.push([a, b, c, d]);

/** Layouts that agree with the case side of the opened cells (item = case or not, border = orange or not). */
function plainMatching(cells) {
  return PLAIN_LAYOUTS.filter((layout) => {
    const isCase = (j) => layout.includes(j);
    for (let i = 0; i < S.CELLS; i++) {
      if (!cells[i]) continue;
      if (isCase(i) !== (S.itemOf(cells[i]) === S.ITEM_CASE)) return false;
      const glows = neighbours(i).some(isCase);
      if (glows !== (S.borderOf(cells[i]) === S.BORDER_OF_CASE)) return false;
    }
    return true;
  });
}

/** Open a random subset of a real card. */
function randomPosition(card, rng, opened) {
  const order = [...Array(S.CELLS).keys()].sort(() => rng() - 0.5);
  const keep = new Set(order.slice(0, opened));
  return cellsOf(card, (i) => keep.has(i));
}

// ---------------------------------------------------------------------------

test('there are C(30,4) = 27405 layouts and their glow masks are right', () => {
  assert.equal(S.LAYOUTS.length, 27405);
  assert.equal(PLAIN_LAYOUTS.length, 27405);
  for (let k = 0; k < S.LAYOUTS.length; k += 97) {
    const layout = PLAIN_LAYOUTS[k];
    const mask = layout.reduce((m, c) => m | (1 << c), 0);
    const idx = S.LAYOUTS.indexOf(mask);
    assert.ok(idx >= 0);
    let glow = 0;
    for (let i = 0; i < S.CELLS; i++) if (neighbours(i).some((j) => layout.includes(j))) glow |= 1 << i;
    assert.equal(S.GLOW[idx], glow);
  }
});

test('every border on every real full card follows the rule', () => {
  for (const card of CARDS.full) {
    const items = itemsOf(card);
    const expected = card.borders.join('').split('').map((ch) => BORDER[ch]);
    assert.deepEqual(S.bordersFor(items), expected, card.id);
    assert.deepEqual(items.map((_, i) => borderPlain(items, i)), expected, card.id);
  }
});

test('a fully opened real card has exactly one layout and the right red count', () => {
  for (const card of CARDS.full) {
    const cells = cellsOf(card);
    const reds = card.items.join('').split('R').length - 1;
    const position = S.analyze(cells);
    assert.equal(position.status, 'done', card.id);
    assert.equal(position.layouts, 1, card.id);
    assert.equal(S.redPlacements(position.info, reds), 1, card.id);
    assert.equal(S.redPlacements(position.info, reds + 1), 0, card.id);
    assert.equal(S.analyze(cells, reds).status, 'done', card.id);
    assert.equal(S.analyze(cells, reds - 1).status, 'conflict', card.id);
  }
});

test('the maintainer\'s Turbovik card: the 4th case is (1,1) or (3,1), 50/50', () => {
  const cells = cellsOf(CARDS.partial[0]);
  const position = S.analyze(cells);
  assert.equal(position.status, 'open');
  assert.equal(position.found, 3);
  assert.equal(position.layouts, 2);
  assert.equal(position.caseChance[at(1, 1)], 0.5);
  assert.equal(position.caseChance[at(3, 1)], 0.5);
  const others = [...position.caseChance].filter((p, i) => p > 0 && i !== at(1, 1) && i !== at(3, 1));
  assert.deepEqual(others, [1, 1, 1], 'only the three found cases are certain');
  // Both remaining cells are equal; the recommendation must be one of them.
  const best = S.recommend(cells, 'mean', 0, null);
  assert.ok([at(1, 1), at(3, 1)].includes(best.cell));
  assert.equal(best.mean, 1.5);
});

test('case chances match a brute force on random real positions', () => {
  const rng = random(7);
  for (let k = 0; k < 24; k++) {
    const card = CARDS.full[k % CARDS.full.length];
    const cells = randomPosition(card, rng, 2 + (k % 10));
    const plain = plainMatching(cells);
    const position = S.analyze(cells);
    assert.equal(position.layouts, plain.length);
    for (let i = 0; i < S.CELLS; i++) {
      const expected = plain.filter((l) => l.includes(i)).length / plain.length;
      assert.ok(Math.abs(position.caseChance[i] - expected) < 1e-12, `cell ${i}`);
    }
  }
});

test('joint outcome counts (case, orange, both) match a brute force', () => {
  const rng = random(11);
  const { count, cCase, cGlow, cBoth } = S.internals;
  for (let k = 0; k < 12; k++) {
    const card = CARDS.full[k % CARDS.full.length];
    const cells = randomPosition(card, rng, 3 + (k % 7));
    const plain = plainMatching(cells);
    const view = S.matching(S.readCells(cells));
    count(view.masks, view.glows, 0, view.n, (1 << S.CELLS) - 1);
    for (let i = 0; i < S.CELLS; i++) {
      const isCase = plain.filter((l) => l.includes(i));
      const glows = plain.filter((l) => neighbours(i).some((j) => l.includes(j)));
      const both = isCase.filter((l) => neighbours(i).some((j) => l.includes(j)));
      assert.deepEqual([cCase[i], cGlow[i], cBoth[i]], [isCase.length, glows.length, both.length], `cell ${i}`);
    }
  }
});

test('red clues never change case odds, and red placements match a brute force', () => {
  // Open all but a few cells of a real card, then place red items in the closed
  // cells in every possible way and check every opened border.
  const rng = random(3);
  for (let k = 0; k < 18; k++) {
    const card = CARDS.full[k % CARDS.full.length];
    const cells = randomPosition(card, rng, S.CELLS - 10 - (k % 4));
    const info = S.readCells(cells);
    const plain = plainMatching(cells);
    const closed = [...Array(S.CELLS).keys()].filter((i) => !cells[i]);
    const counts = plain.map((layout) => {
      const byTotal = new Array(S.CELLS + 1).fill(0);
      const free = closed.filter((i) => !layout.includes(i));
      for (let bits = 0; bits < 1 << free.length; bits++) {
        const items = cells.map((code) => (code ? S.itemOf(code) : S.ITEM_COMMON));
        for (const c of layout) items[c] = S.ITEM_CASE;
        free.forEach((c, j) => { if ((bits >> j) & 1) items[c] = S.ITEM_RED; });
        let ok = true;
        for (let i = 0; i < S.CELLS && ok; i++) if (cells[i] && borderPlain(items, i) !== S.borderOf(cells[i])) ok = false;
        if (ok) byTotal[items.filter((x) => x === S.ITEM_RED).length]++;
      }
      return byTotal;
    });
    // Same red count for every layout: the red side carries no case information.
    for (const byTotal of counts) assert.deepEqual(byTotal, counts[0], card.id);
    for (let total = 0; total <= S.CELLS; total++) {
      assert.equal(S.redPlacements(info, total), counts[0][total], `${card.id} total ${total}`);
    }
    assert.equal(S.redPlacements(info, null), counts[0].reduce((a, b) => a + b, 0));
  }
});

test('contradictory input is reported, and the wrong cell is among the suspects', () => {
  const rng = random(5);
  let checked = 0;
  for (let k = 0; checked < 20 && k < 400; k++) {
    const card = CARDS.full[k % CARDS.full.length];
    const cells = randomPosition(card, rng, 6 + (k % 12));
    const openedCells = cells.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
    const wrong = openedCells[Math.floor(rng() * openedCells.length)];
    const code = 1 + Math.floor(rng() * S.CODES);
    if (code === cells[wrong]) continue;
    cells[wrong] = code;
    if (S.analyze(cells).status !== 'conflict') continue; // the slip happened to be possible
    const suspects = S.findSuspects(cells);
    assert.ok(suspects.length > 0);
    assert.ok(suspects.some((s) => s.cell === wrong), `cell ${wrong} not suspected`);
    checked++;
  }
  assert.equal(checked, 20);
});

test('a red-only slip is caught: gray border next to an opened red item', () => {
  const cells = new Array(S.CELLS).fill(0);
  cells[at(2, 2)] = S.codeOf(S.ITEM_RED, S.BORDER_OF_NONE);
  cells[at(2, 3)] = S.codeOf(S.ITEM_COMMON, S.BORDER_OF_NONE);
  assert.equal(S.analyze(cells).status, 'conflict');
  const suspects = S.findSuspects(cells).map((s) => s.cell);
  assert.ok(suspects.includes(at(2, 3)) || suspects.includes(at(2, 2)));
});

test('a certain case is always recommended first', () => {
  const rng = random(9);
  let seen = 0;
  for (let k = 0; k < 300 && seen < 5; k++) {
    const card = CARDS.full[k % CARDS.full.length];
    const cells = randomPosition(card, rng, 10 + (k % 10));
    const position = S.analyze(cells);
    if (position.status !== 'open') continue;
    const certain = [...position.caseChance].map((p, i) => (p === 1 && !cells[i] ? i : -1)).filter((i) => i >= 0);
    if (!certain.length) continue;
    const best = S.recommend(cells, 'mean', 0, null);
    assert.ok(certain.includes(best.cell));
    assert.equal(best.source, 'certain');
    seen++;
  }
  assert.ok(seen >= 3);
});

test('the search never recommends a cell whose outcome is already known', () => {
  const rng = random(13);
  for (let k = 0; k < 10; k++) {
    const card = CARDS.full[k % CARDS.full.length];
    const cells = randomPosition(card, rng, 4 + k);
    const position = S.analyze(cells);
    if (position.status !== 'open') continue;
    const best = S.recommend(cells, 'mean', 0, null);
    assert.equal(cells[best.cell], 0, 'recommended an opened cell');
    assert.ok(position.caseChance[best.cell] > 0 || S.cutShare(position, best.cell) > 0);
  }
});

test('each opening book beats the original solver at its own goal', () => {
  const start = (goal) => S.startSearch(S.analyze(new Array(S.CELLS).fill(0)), goal, 0, S.decodeBook(Book[goal]())).best;
  const mean = start('mean');
  const limit = start('limit');
  for (const best of [mean, limit]) {
    assert.equal(best.source, 'book');
    assert.equal(best.n, 27405);
  }
  // The original solver: 11.389 openings on average, 32.3% of cards within 10.
  assert.ok(mean.mean < 11.09, `mean ${mean.mean}`);
  assert.ok(limit.inLimit > 0.38, `within 10: ${limit.inLimit}`);
  assert.ok(limit.inLimit > mean.inLimit && mean.mean < limit.mean, 'the two goals differ');
});

test('a book that does not fit the rules is refused', () => {
  const bytes = Book.mean();
  assert.throws(() => S.decodeBook(bytes.subarray(0, bytes.length - 1)));
});

test('a mirrored position is still found in the book', () => {
  const book = S.decodeBook(Book.mean());
  const first = book.cell[0];
  for (const map of S.SYMMETRIES) {
    const cells = new Array(S.CELLS).fill(0);
    cells[map[first]] = S.codeOf(S.ITEM_COMMON, S.BORDER_OF_NONE);
    const position = S.analyze(cells);
    const search = S.startSearch(position, 'mean', 1, book);
    assert.equal(search.best.source, 'book', `symmetry ${map.join(',')}`);
  }
});

test('the fixtures shared with Python are current', () => {
  const { makeFixtures } = require('../scripts/make-fixtures.js');
  assert.deepEqual(JSON.parse(JSON.stringify(makeFixtures())), require('./fixtures.json'), 'run node scripts/make-fixtures.js');
});

test('helper.html is built from the current sources', () => {
  const { build } = require('../scripts/build.js');
  const page = require('fs').readFileSync(require('path').join(__dirname, '..', 'helper.html'), 'utf8');
  assert.ok(page.replace(/\r\n/g, '\n') === build(), 'run npm run build');
});
