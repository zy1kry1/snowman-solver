// Play every one of the 27,405 layouts with several policies and print the results.
// Usage: node scripts/benchmark.js [--quick]   (--quick skips the fixed openings)
'use strict';
const S = require('../src/solver.js');
const Book = require('../src/book.js');

const ALL = (1 << S.CELLS) - 1;
const { count, badness, quickPick, partition, cCase, cGlow, cBoth } = S.internals;

/**
 * Play all layouts at once: layouts that look the same to the player stay together.
 * policy(position, spent) returns the next cell. Returns hist[embers] = layouts.
 */
function play(policy) {
  const hist = new Float64Array(S.CELLS + 1);
  const masks = Int32Array.from(S.LAYOUTS);
  const glows = Int32Array.from(S.GLOW);
  const visit = (lo, hi, opened, spent) => {
    if (lo === hi) return;
    const cases = masks[lo] & opened;
    const found = S.popcount(cases);
    if (found === S.CASES) {
      hist[spent] += hi - lo;
      return;
    }
    const position = {
      status: 'open',
      found,
      info: { opened, cases, glow: glows[lo] & opened },
      view: { masks: masks.slice(lo, hi), glows: glows.slice(lo, hi), n: hi - lo },
      layouts: hi - lo,
    };
    const cell = policy(position, spent);
    if ((opened >>> cell) & 1) throw new Error('Policy opened the same cell twice');
    const cut = [0, 0, 0];
    partition(masks, glows, lo, hi, cell, cut);
    const now = opened | (1 << cell);
    visit(lo, cut[0], now, spent + 1);
    visit(cut[0], cut[1], now, spent + 1);
    visit(cut[1], cut[2], now, spent + 1);
    visit(cut[2], hi, now, spent + 1);
  };
  visit(0, masks.length, 0, 0);
  return S.summarize(hist, 0);
}

// --- Policies -----------------------------------------------------------------

/** Pick the closed cell with the highest value; the first one wins ties, as in the original. */
const pickBy = (value) => ({ info, view }) => {
  const closed = ALL & ~info.opened;
  count(view.masks, view.glows, 0, view.n, closed);
  let best = -1;
  let bestValue = -Infinity;
  for (let c = 0; c < S.CELLS; c++) {
    if (!((closed >>> c) & 1)) continue;
    const v = value(c, view.n);
    if (v > bestValue) {
      bestValue = v;
      best = c;
    }
  }
  return best;
};

/** The original formula: P(case) and P(orange border) multiplied as if independent. */
const original = pickBy((c, n) => {
  const p = cCase[c] / n;
  const q = cGlow[c] / n;
  const both = cBoth[c];
  const left =
    (n - cCase[c] - cGlow[c] + both) * (1 - p) * (1 - q) +
    (cGlow[c] - both) * (1 - p) * q +
    (cCase[c] - both) * p * (1 - q) +
    both * p * q;
  return 1 - (1 - p) * (left / n) ** 2;
});
const exactCounts = pickBy((c, n) => 1 - badness(c, n));
const likeliest = pickBy((c) => cCase[c]);

const search = (goal, book) => (position, spent) => {
  const s = S.startSearch(position, goal, spent, book);
  while (s.step());
  return s.best.cell;
};

/** Open the listed cells first, whatever they show, then hand over to `then`. */
const opening = (cells, then) => (position, spent) => {
  const next = cells.find((c) => !((position.info.opened >>> c) & 1));
  return next === undefined ? then(position, spent) : next;
};

/** The same list, but certain cases come first and cells that can tell nothing are skipped. */
const flexibleOpening = (cells, then) => (position, spent) => {
  const { info, view } = position;
  const closed = ALL & ~info.opened;
  count(view.masks, view.glows, 0, view.n, closed);
  const sure = quickPick(view.n, closed);
  if (cCase[sure] === view.n) return sure;
  const next = cells.find(
    (c) => (closed >>> c) & 1 && !(cCase[c] === 0 && (cGlow[c] === 0 || cGlow[c] === view.n)),
  );
  return next === undefined ? then(position, spent) : next;
};

const at = (...pairs) => pairs.map(([r, c]) => (r - 1) * S.COLS + c - 1);
const OPENINGS = [
  ['4 клетки «ромб» (2,2) (2,5) (4,2) (4,5)', at([2, 2], [2, 5], [4, 2], [4, 5])],
  ['4 клетки «центральный крест» (2,3) (3,2) (3,5) (4,3)', at([2, 3], [3, 2], [3, 5], [4, 3])],
  ['4 клетки «диагональ» (1,3) (2,5) (4,2) (5,4)', at([1, 3], [2, 5], [4, 2], [5, 4])],
  ['6 клеток «ход конём» (2,4) (4,3) (1,2) (5,5) (3,1) (3,6)', at([2, 4], [4, 3], [1, 2], [5, 5], [3, 1], [3, 6])],
  ['6 клеток без названия (1,3) (2,1) (2,5) (4,2) (4,6) (5,4)', at([1, 3], [2, 1], [2, 5], [4, 2], [4, 6], [5, 4])],
  ['6 клеток из видео (1,5) (2,3) (3,1) (3,6) (4,3) (5,5)', at([1, 5], [2, 3], [3, 1], [3, 6], [4, 3], [5, 5])],
  ['7 клеток из видео (1,2) (1,5) (3,1) (3,3) (3,6) (5,2) (5,5)', at([1, 2], [1, 5], [3, 1], [3, 3], [3, 6], [5, 2], [5, 5])],
  ['8 клеток «полное покрытие А»', at([2, 3], [4, 4], [1, 2], [3, 1], [5, 2], [1, 5], [3, 6], [5, 5])],
  ['8 клеток «полное покрытие Б»', at([2, 4], [4, 3], [1, 2], [3, 1], [5, 2], [1, 5], [3, 6], [5, 5])],
  ['8 клеток «полное покрытие В»', at([3, 3], [3, 4], [1, 2], [3, 1], [5, 2], [1, 5], [3, 6], [5, 5])],
  ['8 клеток, полное покрытие из видео', at([1, 2], [1, 5], [2, 5], [3, 1], [3, 3], [4, 6], [5, 2], [5, 4])],
];

// --- Report -------------------------------------------------------------------

function row(name, policy) {
  const t = performance.now();
  const r = play(policy);
  const cells = [name, r.mean.toFixed(3), `${(100 * r.inLimit).toFixed(1)}%`, r.worst];
  console.log(`| ${cells.join(' | ')} |${process.argv.includes('--time') ? ` ${((performance.now() - t) / 1000).toFixed(1)} s` : ''}`);
  return r;
}

function main() {
  const books = { mean: S.decodeBook(Book.mean()), limit: S.decodeBook(Book.limit()) };
  console.log(`Layouts: ${S.LAYOUTS.length}, equally likely. Red items: any number (they do not change the result).\n`);
  console.log('| Стратегия | Среднее | ≤10 открытий | Худший случай |\n|---|---|---|---|');
  row('Исходный решатель', original);
  row('Исходный с точным подсчётом исходов', exactCounts);
  row('Всегда самая вероятная клетка', likeliest);
  row('Перебор на один ход (без книги)', search('mean', null));
  row('Наш решатель, цель «минимум угольков»', search('mean', books.mean));
  row('Наш решатель, цель «не больше 10 открытий»', search('limit', books.limit));
  if (process.argv.includes('--quick')) return;

  const after = search('mean', null);
  console.log('\nОткрыть все клетки схемы подряд, дальше играет наш решатель:\n');
  console.log('| Схема | Среднее | ≤10 открытий | Худший случай |\n|---|---|---|---|');
  for (const [name, cells] of OPENINGS) row(name, opening(cells, after));
  console.log('\nТа же схема, но верные кейсы открываются сразу, а бесполезные клетки пропускаются:\n');
  console.log('| Схема | Среднее | ≤10 открытий | Худший случай |\n|---|---|---|---|');
  for (const [name, cells] of OPENINGS) row(name, flexibleOpening(cells, after));
  console.log('\nСхема целиком, дальше всегда самая вероятная клетка (игра без решателя):\n');
  console.log('| Схема | Среднее | ≤10 открытий | Худший случай |\n|---|---|---|---|');
  for (const [name, cells] of OPENINGS) row(name, opening(cells, likeliest));
}

if (require.main === module) main();
module.exports = { play, search, original, exactCounts, likeliest };
