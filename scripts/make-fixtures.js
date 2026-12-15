'use strict';
// Writes tests/fixtures.json: positions with the answers of src/solver.js.
// tests/solver.test.js checks they are current; tests/test_solver.py checks that
// snow_solver.py gives the same ones.

const fs = require('fs');
const path = require('path');
const S = require('../src/solver.js');
const Book = require('../src/book.js');
const CARDS = require('../tests/cards.json');

const ITEM = { g: S.ITEM_COMMON, R: S.ITEM_RED, O: S.ITEM_CASE };
const BORDER = { g: S.BORDER_OF_NONE, R: S.BORDER_OF_RED, O: S.BORDER_OF_CASE };

function cellsOf(card, keep) {
  return Array.from({ length: S.CELLS }, (_, i) => {
    const item = card.items[Math.floor(i / S.COLS)][i % S.COLS];
    return item !== '.' && keep(i) ? S.codeOf(ITEM[item], BORDER[card.borders[Math.floor(i / S.COLS)][i % S.COLS]]) : 0;
  });
}

function positions(books) {
  const list = [{ name: 'empty card', cells: new Array(S.CELLS).fill(0) }];
  list.push({ name: CARDS.partial[0].id, cells: cellsOf(CARDS.partial[0], () => true) });
  CARDS.full.forEach((card, k) => {
    list.push({ name: `${card.id}, all cells`, cells: cellsOf(card, () => true) });
    // Cells far from the book: every few cells in a fixed scattered order.
    for (const opened of [3, 6, 10]) {
      const keep = new Set(Array.from({ length: opened }, (_, j) => (j * 7 + k * 5 + opened) % S.CELLS));
      list.push({ name: `${card.id}, ${keep.size} scattered cells`, cells: cellsOf(card, (i) => keep.has(i)) });
    }
    // Positions the book knows: follow its advice on this card.
    const cells = new Array(S.CELLS).fill(0);
    const full = cellsOf(card, () => true);
    for (let step = 1; step <= 5; step++) {
      const best = S.recommend(cells, 'mean', step - 1, books.mean);
      if (!best) break;
      cells[best.cell] = full[best.cell];
      if (step === 2 || step === 5) list.push({ name: `${card.id}, ${step} steps by the book`, cells: cells.slice() });
    }
  });
  const wrong = cellsOf(CARDS.full[0], () => true);
  wrong[0] = S.codeOf(S.ITEM_COMMON, S.BORDER_OF_CASE);
  list.push({ name: 'contradiction: orange border without a case', cells: wrong });
  const red = new Array(S.CELLS).fill(0);
  red[7] = S.codeOf(S.ITEM_RED, S.BORDER_OF_NONE);
  red[8] = S.codeOf(S.ITEM_COMMON, S.BORDER_OF_NONE);
  list.push({ name: 'contradiction: gray border next to a red item', cells: red });
  return list;
}

const round = (best) => best && { cell: best.cell, source: best.source, mean: best.mean, inLimit: best.inLimit, worst: best.worst };

function makeFixtures() {
  const books = { mean: S.decodeBook(Book.mean()), limit: S.decodeBook(Book.limit()) };
  return positions(books).map(({ name, cells }) => {
    const p = S.analyze(cells);
    const opened = S.popcount(p.info.opened);
    const best = {};
    for (const goal of S.GOALS) {
      best[goal] = round(S.recommend(cells, goal, opened, books[goal]));
      if (p.layouts < 8000) best[`${goal}NoBook`] = round(S.recommend(cells, goal, opened, null));
    }
    return {
      name,
      cells,
      status: p.status,
      layouts: p.layouts,
      caseCounts: Array.from(p.caseChance, (chance) => Math.round(chance * p.layouts)),
      redPlacements: { any: S.redPlacements(p.info, null), five: S.redPlacements(p.info, 5), seven: S.redPlacements(p.info, 7) },
      best,
    };
  });
}

if (require.main === module) {
  const list = makeFixtures();
  fs.writeFileSync(path.join(__dirname, '..', 'tests', 'fixtures.json'), `[\n${list.map((f) => JSON.stringify(f)).join(',\n')}\n]\n`);
  console.log(`${list.length} positions`);
}

module.exports = { makeFixtures };
