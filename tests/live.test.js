'use strict';
// Screen watching: from readings over time to changes of the card. Drawn boards and made-up
// readings, so this checks the logic, not the accuracy on the real game.

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/solver.js');
const L = require('../src/live.js');
const CARDS = require('./cards.json');
const { drawBoard } = require('./draw-board.js');

const EMPTY = new Array(S.CELLS).fill(0);
const COMMON = S.codeOf(S.ITEM_COMMON, S.BORDER_OF_NONE);
const RED = S.codeOf(S.ITEM_RED, S.BORDER_OF_NONE);
const CASE = S.codeOf(S.ITEM_CASE, S.BORDER_OF_NONE);

const withCells = (changes, from = EMPTY) => from.map((code, i) => (i in changes ? changes[i] : code));
const reading = (cells, unsure = []) => ({
  cells,
  sure: cells.map((_, i) => (unsure.includes(i) ? 0.1 : 1)),
  stateSure: new Array(S.CELLS).fill(1),
  clear: S.CELLS,
});

/** A page without a page: applies what the session says. */
function watch(cells = EMPTY) {
  const session = L.createSession();
  const page = {
    cells, kinds: [], last: null, session,
    show(what, times = 1) {
      for (let k = 0; k < times; k++) {
        page.last = session.observe(what, page.cells);
        page.kinds.push(page.last.kind);
        if (page.last.cells) page.cells = page.last.cells;
      }
      return page;
    },
    enter(changes) {
      const next = withCells(changes, page.cells);
      session.playerChanged(page.cells, next);
      page.cells = next;
      return page;
    },
  };
  return page;
}

test('a cell counts after two equal readings, not after one', () => {
  const page = watch().show(reading(EMPTY), 3).show(reading(withCells({ 7: COMMON })));
  assert.equal(page.cells[7], 0);
  page.show(reading(withCells({ 7: COMMON })));
  assert.equal(page.cells[7], COMMON);
});

test('a flicker during the opening animation is ignored', () => {
  const page = watch().show(reading(EMPTY), 3).show(reading(withCells({ 7: RED }))).show(reading(withCells({ 7: COMMON })), 2);
  assert.equal(page.cells[7], COMMON);
  assert.equal(page.kinds.filter((k) => k === 'update').length, 1);
});

test('a covered or missing board changes nothing', () => {
  const card = withCells({ 3: COMMON, 9: CASE });
  const covered = { ...reading(EMPTY), clear: 20 };
  const page = watch(card).show(reading(card), 3).show(null, 10).show(covered, 10);
  assert.deepEqual(page.cells, card);
  assert.equal(page.last.kind, 'hidden');
});

test('an unclear cell is asked about, and the answer stays', () => {
  const screen = reading(withCells({ 7: RED }), [7]);
  const page = watch().show(reading(EMPTY), 3).show(screen, 5);
  assert.equal(page.cells[7], 0);
  assert.deepEqual(page.last.doubts, [7]);
  page.enter({ 7: CASE }).show(screen, 10);
  assert.equal(page.cells[7], CASE);
  assert.deepEqual(page.last.doubts, []);
});

test("the player's correction wins over the screen", () => {
  const screen = reading(withCells({ 7: RED }));
  const page = watch().show(screen, 3).enter({ 7: COMMON }).show(screen, 20);
  assert.equal(page.cells[7], COMMON);
});

test('the next card starts a fresh one only when the old cells are closed again', () => {
  const card = withCells({ 3: COMMON, 9: CASE, 20: RED });
  const page = watch().show(reading(card), 3);
  page.show(reading(EMPTY), 2);
  assert.deepEqual(page.cells, card);
  page.show(reading(EMPTY));
  assert.equal(page.last.kind, 'fresh');
  assert.deepEqual(page.cells, EMPTY);
  assert.equal(page.kinds.filter((k) => k === 'fresh').length, 1);
});

test('a card left over from before gives way to what is on the screen', () => {
  const page = watch(withCells({ 0: COMMON, 1: RED, 2: CASE })).show(reading(withCells({ 2: CASE, 14: COMMON })), 3);
  assert.equal(page.last.kind, 'fresh');
  assert.deepEqual(page.cells, withCells({ 2: CASE, 14: COMMON }));
});

test('a cell entered ahead of the screen does not start a new card', () => {
  const page = watch().show(reading(EMPTY), 3).enter({ 7: COMMON }).show(reading(EMPTY), 20);
  assert.equal(page.cells[7], COMMON);
  assert.ok(!page.kinds.includes('fresh'));
});

test('after a finished card the reader waits until it leaves the screen', () => {
  const card = CARDS.full[1];
  const letters = 'gRO';
  const code = (i) => S.codeOf(letters.indexOf(card.items[Math.floor(i / S.COLS)][i % S.COLS]), letters.indexOf(card.borders[Math.floor(i / S.COLS)][i % S.COLS]));
  const all = EMPTY.map((_, i) => code(i));
  assert.equal(S.analyze(all).status, 'done');
  const page = watch().show(reading(all), 3);
  page.session.playerLeft(page.cells, true);
  page.cells = EMPTY;
  page.show(reading(all), 20);
  assert.deepEqual(page.cells, EMPTY);
  page.show(reading(EMPTY), 3).show(reading(withCells({ 5: all[5] })), 2);
  assert.deepEqual(page.cells, withCells({ 5: all[5] }));
});

test('a second New card, or a pause, does not bring the left card back', () => {
  const card = EMPTY.map((_, i) => (i < 4 ? CASE : COMMON));
  const page = watch().show(reading(card), 3);
  page.session.playerLeft(page.cells, true);
  page.session.playerLeft(EMPTY, false);
  page.cells = EMPTY;
  page.session.resume(page.cells);
  page.show(reading(card), 20);
  assert.deepEqual(page.cells, EMPTY);
  const later = L.createSession(card);
  for (let k = 0; k < 20; k++) assert.equal(later.observe(reading(card), EMPTY).kind, 'same');
});

test("a pause keeps the player's correction but notices another card", () => {
  const screen = reading(withCells({ 7: RED, 8: COMMON }));
  const page = watch().show(screen, 3).enter({ 7: COMMON }).show(screen, 3);
  page.session.resume(page.cells);
  page.show(screen, 20);
  assert.equal(page.cells[7], COMMON);
  page.enter({ 1: COMMON, 2: COMMON, 3: COMMON });
  page.session.resume(page.cells);
  page.show(reading(withCells({ 20: RED })), 3);
  assert.deepEqual(page.cells, withCells({ 20: RED }));
});

test('a key meant for another cell gives way once the cell is really opened', () => {
  const page = watch().show(reading(EMPTY), 3).enter({ 7: COMMON }).show(reading(EMPTY), 5);
  assert.equal(page.cells[7], COMMON);
  page.show(reading(withCells({ 7: CASE })), 6);
  assert.equal(page.cells[7], CASE);
});

test('undo of a screen entry lets the screen enter it again, a cleared cell stays cleared', () => {
  const screen = reading(withCells({ 7: RED }));
  const page = watch().show(screen, 3);
  page.session.playerChanged(page.cells, EMPTY, true);
  page.cells = EMPTY;
  page.show(screen, 3);
  assert.equal(page.cells[7], RED);
  page.enter({ 7: 0 }).show(screen, 20);
  assert.equal(page.cells[7], 0);
});

test('a correction survives a restart of the watching', () => {
  const screen = reading(withCells({ 7: RED, 8: COMMON }));
  const page = watch().show(screen, 3).enter({ 7: COMMON });
  const later = L.createSession(null, page.session.own(), page.cells);
  for (let k = 0; k < 20; k++) assert.equal(later.observe(screen, page.cells).kind, 'same');
});

test('two different cards are never mixed', () => {
  const first = EMPTY.map((_, i) => (i < 4 ? CASE : COMMON));
  const second = EMPTY.map((_, i) => (i >= 26 ? CASE : RED));
  const page = watch(first.map((code, i) => (i < 9 ? code : 0)));
  const before = page.cells;
  page.show(reading(second), 4);
  assert.deepEqual(page.cells, before);
  page.show(reading(second), 2);
  assert.ok(page.kinds.includes('fresh'));
  assert.deepEqual(page.cells, second);
});

test('nothing is corrected while a part of the board is unclear', () => {
  const card = withCells({ 3: CASE, 4: COMMON });
  const page = watch(card).show(reading(card), 3);
  page.show({ ...reading(withCells({ 3: COMMON, 4: COMMON })), clear: 28 }, 20);
  assert.deepEqual(page.cells, card);
});

test('a long absence of the board is reported with the next change', () => {
  const page = watch().show(reading(EMPTY), 3).show(null, 2).show(reading(withCells({ 1: COMMON })), 3);
  assert.deepEqual(page.kinds.filter((k) => k === 'update').length, 1);
  const gaps = [];
  for (const hidden of [2, 20]) {
    const { session } = watch();
    for (let k = 0; k < 3; k++) session.observe(reading(EMPTY), EMPTY);
    for (let k = 0; k < hidden; k++) session.observe(null, EMPTY);
    session.observe(reading(withCells({ 1: COMMON })), EMPTY);
    gaps.push(session.observe(reading(withCells({ 1: COMMON })), EMPTY).gap);
  }
  assert.deepEqual(gaps, [false, true]);
});

test('paid openings are counted through the reveal of a finished card', () => {
  const cases = [13, 14, 19, 27];
  assert.equal(L.paidOpenings([1, 2, 13, 14, 19, 27], cases), 6);
  assert.equal(L.paidOpenings([1, 2, 13, 14, 19], cases), 6);
  assert.equal(L.paidOpenings([1, 2, 13, 14], cases), null);
  assert.equal(L.paidOpenings([], cases), null);
});

const BOARD = { width: 1280, height: 720, x0: 330, y0: 90, pitch: 100, card: CARDS.full[2], closedLook: 'blue' };

test('the reader follows a board that moves and never takes the move for a new card', () => {
  const read = L.createReader();
  const isOpen = (i) => i % 4 === 0;
  const { image, expected } = drawBoard({ ...BOARD, isOpen });
  assert.deepEqual(read(image, 0).cells, expected);
  for (const [dx, dy] of [[4, 4], [60, 30]]) {
    const moved = drawBoard({ ...BOARD, x0: BOARD.x0 + dx, y0: BOARD.y0 + dy, isOpen });
    const found = read(moved.image, 10000 + dx * 1000);
    assert.deepEqual(found && found.cells, expected);
  }
});

test('the reader sees no board where there is none', () => {
  const read = L.createReader();
  const data = new Uint8ClampedArray(1280 * 720 * 4);
  let seed = 1;
  for (let i = 0; i < data.length; i++) data[i] = (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16;
  assert.equal(read({ width: 1280, height: 720, data }, 0), null);
  assert.ok(L.isBlack({ data: new Uint8ClampedArray(4000000) }));
  assert.ok(!L.isBlack({ data }));
});
