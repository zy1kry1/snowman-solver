/*
 * Snowman Lottery solver. Pure logic: no DOM, no timers, no storage.
 *
 * The same file runs in three places: inlined in helper.html, inside the Blob
 * worker, and in Node (tests, benchmark, build). It therefore stays a classic
 * script that exposes one object.
 *
 * Based on the idea of https://github.com/GloomyFolken/SnowmanSolver: list every
 * possible layout, drop the ones that contradict the opened cells, and open the
 * cell that is best for the layouts that remain.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Rules. Everything we assume about the game is here; docs/RESEARCH.md says
  // where each assumption comes from.
  // ---------------------------------------------------------------------------

  const ROWS = 5;
  const COLS = 6;
  const CELLS = ROWS * COLS;
  const CASES = 4;

  // Item kinds and border colours. A cell code is 1 + item * BORDERS.length + border,
  // and 0 means "closed". To add a kind or a colour, add it here and to the UI labels.
  const ITEMS = ['common', 'red', 'case'];
  const BORDERS = ['gray', 'red', 'orange'];

  // Which neighbour decides the border when a cell touches several kinds: the first
  // kind in this list that is present. The in-game help says the border shows the most
  // valuable of the four neighbours, and all 180 borders on six full cards agree.
  const BORDER_PRIORITY = [
    { item: 'case', border: 'orange' },
    { item: 'red', border: 'red' },
  ];
  const BORDER_DEFAULT = 'gray';

  // How many red items a card has. Full cards seen so far have 5, 6 or 7, so the number
  // is not fixed. null = unknown, any number is accepted; a number makes a card that
  // cannot reach it, or exceeds it, contradictory.
  const RED_ITEMS_PER_CARD = null;

  // The second goal: finish a card in this many openings or fewer. The 2026 challenge
  // counts opened cells, not embers, so the limit is the same in Turbovik.
  const OPENING_LIMIT = 10;

  const ITEM_COMMON = ITEMS.indexOf('common');
  const ITEM_RED = ITEMS.indexOf('red');
  const ITEM_CASE = ITEMS.indexOf('case');
  const BORDER_OF_CASE = BORDERS.indexOf(BORDER_PRIORITY.find((p) => p.item === 'case').border);
  const BORDER_OF_RED = BORDERS.indexOf(BORDER_PRIORITY.find((p) => p.item === 'red').border);
  const BORDER_OF_NONE = BORDERS.indexOf(BORDER_DEFAULT);

  // The solver reads "border is orange" as "a case is adjacent" and any other colour
  // as "no case is adjacent". That is only valid while cases win the border.
  if (BORDER_PRIORITY[0].item !== 'case') {
    throw new Error('The solver needs cases to have the highest border priority');
  }

  const codeOf = (item, border) => 1 + item * BORDERS.length + border;
  const itemOf = (code) => Math.floor((code - 1) / BORDERS.length);
  const borderOf = (code) => (code - 1) % BORDERS.length;
  const CODES = ITEMS.length * BORDERS.length;

  // ---------------------------------------------------------------------------
  // Bit helpers and geometry
  // ---------------------------------------------------------------------------

  const ALL = (1 << CELLS) - 1;
  const lowBit = (mask) => 31 - Math.clz32(mask & -mask);

  function popcount(x) {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
  }

  const NEIGHBOURS = new Int32Array(CELLS);
  for (let i = 0; i < CELLS; i++) {
    const r = Math.floor(i / COLS);
    const c = i % COLS;
    let mask = 0;
    if (r > 0) mask |= 1 << (i - COLS);
    if (r < ROWS - 1) mask |= 1 << (i + COLS);
    if (c > 0) mask |= 1 << (i - 1);
    if (c < COLS - 1) mask |= 1 << (i + 1);
    NEIGHBOURS[i] = mask;
  }

  function neighboursOf(mask) {
    let out = 0;
    for (let m = mask; m; m &= m - 1) out |= NEIGHBOURS[lowBit(m)];
    return out;
  }

  // The four symmetries of a 5x6 rectangle. Each one is its own inverse.
  const SYMMETRIES = [0, 1, 2, 3].map((k) => {
    const map = new Uint8Array(CELLS);
    for (let i = 0; i < CELLS; i++) {
      let r = Math.floor(i / COLS);
      let c = i % COLS;
      if (k & 1) r = ROWS - 1 - r;
      if (k & 2) c = COLS - 1 - c;
      map[i] = r * COLS + c;
    }
    return map;
  });

  // ---------------------------------------------------------------------------
  // Layouts. LAYOUTS[i] has a bit per case; GLOW[i] has a bit per cell that
  // touches a case, i.e. per cell whose border would be orange.
  // ---------------------------------------------------------------------------

  const LAYOUTS = [];
  (function build(from, left, mask) {
    if (left === 0) {
      LAYOUTS.push(mask);
      return;
    }
    for (let i = from; i <= CELLS - left; i++) build(i + 1, left - 1, mask | (1 << i));
  })(0, CASES, 0);
  const TOTAL = LAYOUTS.length;
  const GLOW = Int32Array.from(LAYOUTS, neighboursOf);

  /** What the opened cells say about cases, as bit masks. */
  function readCells(cells) {
    let opened = 0;
    let cases = 0;
    let glow = 0;
    let reds = 0;
    let redBorder = 0;
    let noBorder = 0;
    for (let i = 0; i < CELLS; i++) {
      const code = cells[i];
      if (!code) continue;
      const bit = 1 << i;
      opened |= bit;
      if (itemOf(code) === ITEM_CASE) cases |= bit;
      else if (itemOf(code) === ITEM_RED) reds |= bit;
      const border = borderOf(code);
      if (border === BORDER_OF_CASE) glow |= bit;
      else if (border === BORDER_OF_RED) redBorder |= bit;
      else if (border === BORDER_OF_NONE) noBorder |= bit;
    }
    return { opened, cases, glow, reds, redBorder, noBorder };
  }

  /** A view of the layouts that agree with the opened cells. */
  function matching(info) {
    const masks = new Int32Array(TOTAL);
    const glows = new Int32Array(TOTAL);
    let n = 0;
    for (let i = 0; i < TOTAL; i++) {
      if ((LAYOUTS[i] & info.opened) === info.cases && (GLOW[i] & info.opened) === info.glow) {
        masks[n] = LAYOUTS[i];
        glows[n] = GLOW[i];
        n++;
      }
    }
    return { masks, glows, n };
  }

  // ---------------------------------------------------------------------------
  // Red items
  //
  // Red clues do not change the case odds. For every layout that fits, the cells a
  // red clue talks about (opened cells and neighbours of non-orange cells) hold no
  // closed case, so the number of ways to place the red items is the same for each
  // of them. tests/solver.test.js checks this by brute force. Red clues are still
  // useful: they reveal input mistakes, and the history collects them.
  // ---------------------------------------------------------------------------

  const BINOMIAL = [];
  for (let n = 0; n <= CELLS; n++) {
    BINOMIAL[n] = new Float64Array(CELLS + 1);
    BINOMIAL[n][0] = 1;
    for (let k = 1; k <= n; k++) BINOMIAL[n][k] = BINOMIAL[n - 1][k - 1] + (BINOMIAL[n - 1][k] || 0);
  }

  /**
   * Number of ways to place the hidden red items for any one layout that fits.
   * `total` is the number of red items on the card; null counts every possible total.
   */
  function redPlacements(info, total) {
    const closed = ALL & ~info.opened;
    if (neighboursOf(info.reds) & info.noBorder) return 0;
    const free = closed & ~neighboursOf(info.noBorder);
    const hiddenCases = CASES - popcount(info.cases);
    // Each red border needs a red neighbour. Skip the ones an opened red item explains.
    const needs = [];
    for (let m = info.redBorder; m; m &= m - 1) {
      const around = NEIGHBOURS[lowBit(m)];
      if (!(around & info.reds)) needs.push(around & free);
    }
    const choose = (n) => {
      if (n < 0) return 0;
      if (total === null) return 2 ** n;
      const k = total - popcount(info.reds);
      return k < 0 || k > n ? 0 : BINOMIAL[n][k];
    };
    // Inclusion-exclusion over "this red border has no red neighbour".
    const walk = (i, blocked, sign) =>
      i === needs.length
        ? sign * choose(popcount(free & ~blocked) - hiddenCases)
        : walk(i + 1, blocked, sign) + walk(i + 1, blocked | needs[i], -sign);
    return Math.max(0, walk(0, 0, 1));
  }

  // ---------------------------------------------------------------------------
  // Outcome counts and the fast heuristic
  // ---------------------------------------------------------------------------

  const cCase = new Int32Array(CELLS);
  const cGlow = new Int32Array(CELLS);
  const cBoth = new Int32Array(CELLS);

  /** Exact joint counts for layouts [lo, hi): how often each closed cell is a case, glows, or both. */
  function count(masks, glows, lo, hi, closed) {
    cCase.fill(0);
    cGlow.fill(0);
    cBoth.fill(0);
    for (let i = lo; i < hi; i++) {
      const glow = glows[i];
      for (let m = masks[i] & closed; m; m &= m - 1) {
        const c = lowBit(m);
        cCase[c]++;
        cBoth[c] += (glow >>> c) & 1;
      }
      for (let m = glow & closed; m; m &= m - 1) cGlow[lowBit(m)]++;
    }
  }

  /** Share of layouts expected to survive opening `c`: sum(count^2) / N^2 over the 4 outcomes. */
  function survivors(c, n) {
    const both = cBoth[c];
    const caseOnly = cCase[c] - both;
    const glowOnly = cGlow[c] - both;
    const none = n - both - caseOnly - glowOnly;
    return (both * both + caseOnly * caseOnly + glowOnly * glowOnly + none * none) / (n * n);
  }

  /** Lower is better. Same shape as the original priority, with exact joint counts. */
  const badness = (c, n) => (1 - cCase[c] / n) * survivors(c, n) ** 2;

  /** Best closed cell by the heuristic. Expects count() to have run. Returns -1 if none is useful. */
  function quickPick(n, closed) {
    let best = -1;
    let bestValue = Infinity;
    for (let m = closed; m; m &= m - 1) {
      const c = lowBit(m);
      if (cCase[c] === n) return c;
      if (cCase[c] === 0 && (cGlow[c] === 0 || cGlow[c] === n)) continue;
      const value = badness(c, n);
      if (value < bestValue) {
        bestValue = value;
        best = c;
      }
    }
    return best;
  }

  /** Reorder [lo, hi) into the 4 outcomes of opening `c`; returns the 3 inner boundaries in `cut`. */
  const tmpMask = new Int32Array(TOTAL);
  const tmpGlow = new Int32Array(TOTAL);
  function partition(masks, glows, lo, hi, c, cut) {
    const size = [0, 0, 0, 0];
    for (let i = lo; i < hi; i++) size[(((masks[i] >>> c) & 1) << 1) | ((glows[i] >>> c) & 1)]++;
    const at = [lo, lo + size[0], lo + size[0] + size[1], hi - size[3]];
    cut[0] = at[1];
    cut[1] = at[2];
    cut[2] = at[3];
    for (let i = lo; i < hi; i++) {
      const k = (((masks[i] >>> c) & 1) << 1) | ((glows[i] >>> c) & 1);
      const j = at[k]++;
      tmpMask[j] = masks[i];
      tmpGlow[j] = glows[i];
    }
    masks.set(tmpMask.subarray(lo, hi), lo);
    glows.set(tmpGlow.subarray(lo, hi), lo);
  }

  /**
   * Let the heuristic play every layout of [lo, hi) to the end.
   * Adds to hist[d] the layouts that finish after `depth + d` more embers.
   */
  function playOut(masks, glows, lo, hi, closed, casesLeft, depth, hist) {
    const n = hi - lo;
    if (n === 0) return;
    if (n === 1 || casesLeft === 0) {
      hist[depth + casesLeft] += n;
      return;
    }
    count(masks, glows, lo, hi, closed);
    const c = quickPick(n, closed);
    const cut = [0, 0, 0];
    partition(masks, glows, lo, hi, c, cut);
    const rest = closed & ~(1 << c);
    playOut(masks, glows, lo, cut[0], rest, casesLeft, depth + 1, hist);
    playOut(masks, glows, cut[0], cut[1], rest, casesLeft, depth + 1, hist);
    playOut(masks, glows, cut[1], cut[2], rest, casesLeft - 1, depth + 1, hist);
    playOut(masks, glows, cut[2], hi, rest, casesLeft - 1, depth + 1, hist);
  }

  // ---------------------------------------------------------------------------
  // Goals. A histogram of "embers still needed" is turned into a score; lower wins.
  // ---------------------------------------------------------------------------

  const GOALS = ['mean', 'limit'];

  function summarize(hist, spent) {
    let n = 0;
    let sum = 0;
    let inLimit = 0;
    let worst = 0;
    for (let d = 0; d < hist.length; d++) {
      if (!hist[d]) continue;
      n += hist[d];
      sum += hist[d] * d;
      if (spent + d <= OPENING_LIMIT) inLimit += hist[d];
      worst = d;
    }
    return { n, mean: n ? sum / n : 0, inLimit: n ? inLimit / n : 0, worst };
  }

  /** "limit" is its own objective: chance to fit first, mean only breaks ties. */
  function score(summary, goal) {
    return goal === 'limit' ? (1 - summary.inLimit) * 1e4 + summary.mean : summary.mean;
  }

  // ---------------------------------------------------------------------------
  // Opening book: a full decision tree found offline (tools/book-search).
  //
  // Bytes are cells in pre-order. Forced nodes (one layout left, or a certain case)
  // are not stored, because the solver derives them. The tree is followed by looking
  // at which of its cells are opened, so the order in which the player opened them
  // does not matter, and mirrored positions are found by trying the 4 symmetries.
  // ---------------------------------------------------------------------------

  function decodeBook(bytes) {
    const cellAt = [];
    const child = []; // 4 per node, -1 = outcome impossible or card finished
    const masks = Int32Array.from(LAYOUTS);
    const glows = Int32Array.from(GLOW);
    let next = 0;
    const visit = (lo, hi, closed, casesLeft) => {
      if (lo === hi || casesLeft === 0) return -1;
      let certain = closed;
      for (let i = lo; i < hi && certain; i++) certain &= masks[i];
      const c = certain ? lowBit(certain) : bytes[next++];
      const node = cellAt.length;
      cellAt.push(c);
      child.push(-1, -1, -1, -1);
      const cut = [0, 0, 0];
      partition(masks, glows, lo, hi, c, cut);
      const rest = closed & ~(1 << c);
      child[node * 4] = visit(lo, cut[0], rest, casesLeft);
      child[node * 4 + 1] = visit(cut[0], cut[1], rest, casesLeft);
      child[node * 4 + 2] = visit(cut[1], cut[2], rest, casesLeft - 1);
      child[node * 4 + 3] = visit(cut[2], hi, rest, casesLeft - 1);
      return node;
    };
    visit(0, TOTAL, ALL, CASES);
    if (next !== bytes.length) throw new Error('Opening book does not match the rules');
    return { cell: Uint8Array.from(cellAt), child: Int32Array.from(child) };
  }

  /** Find this position in the book, or null when the player left it. */
  function findInBook(book, info) {
    const openedCount = popcount(info.opened);
    for (const map of SYMMETRIES) {
      let node = 0;
      let used = 0;
      while (node >= 0) {
        const c = map[book.cell[node]];
        if (!((info.opened >>> c) & 1)) break;
        used++;
        node = book.child[node * 4 + outcome(info.cases, info.glow, c)];
      }
      if (node >= 0 && used === openedCount) return { node, map };
    }
    return null;
  }

  const outcome = (mask, glow, c) => (((mask >>> c) & 1) << 1) | ((glow >>> c) & 1);

  /** Histogram of embers still needed when the book plays on from this position. */
  function playBook(book, place, view) {
    const hist = new Float64Array(CELLS + 1);
    for (let i = 0; i < view.n; i++) {
      let node = place.node;
      let d = 0;
      while (node >= 0) {
        node = book.child[node * 4 + outcome(view.masks[i], view.glows[i], place.map[book.cell[node]])];
        d++;
      }
      hist[d]++;
    }
    return hist;
  }

  // ---------------------------------------------------------------------------
  // Public entry points
  // ---------------------------------------------------------------------------

  /**
   * Everything the interface shows about a position, except the recommendation.
   * status: "open" (keep playing), "done" (all cases found) or "conflict".
   */
  function analyze(cells, redItems = RED_ITEMS_PER_CARD) {
    const info = readCells(cells);
    const view = matching(info);
    const found = popcount(info.cases);
    const caseChance = new Float64Array(CELLS);
    if (view.n === 0 || redPlacements(info, redItems) === 0) {
      return { status: 'conflict', info, view, found, layouts: 0, caseChance };
    }
    count(view.masks, view.glows, 0, view.n, ALL);
    for (let c = 0; c < CELLS; c++) caseChance[c] = cCase[c] / view.n;
    return { status: found === CASES ? 'done' : 'open', info, view, found, layouts: view.n, caseChance };
  }

  /** Share of the remaining layouts that opening `cell` is expected to rule out. */
  function cutShare(position, cell) {
    count(position.view.masks, position.view.glows, 0, position.view.n, 1 << cell);
    return 1 - survivors(cell, position.view.n);
  }

  /**
   * Start looking for the best cell. `spent` is the number of embers already paid.
   *
   * The result has `best` ready at once and step(), which tries one more candidate and
   * returns false when nothing is left to try. Callers decide how long to keep stepping.
   */
  function startSearch(position, goal, spent, book) {
    const { info, view, found } = position;
    const closed = ALL & ~info.opened;
    const casesLeft = CASES - found;

    let certain = closed;
    for (let i = 0; i < view.n && certain; i++) certain &= view.masks[i];

    const place = book ? findInBook(book, info) : null;
    if (place) {
      const cell = certain ? lowBit(certain) : place.map[book.cell[place.node]];
      const hist = playBook(book, place, view);
      const best = { cell, source: certain ? 'certain' : 'book', ...summarize(hist, spent) };
      return { best, done: true, tried: 1, step: () => false };
    }

    const masks = new Int32Array(view.n);
    const glows = new Int32Array(view.n);
    const evaluate = (cell) => {
      masks.set(view.masks.subarray(0, view.n));
      glows.set(view.glows.subarray(0, view.n));
      const hist = new Float64Array(CELLS + 1);
      const cut = [0, 0, 0];
      partition(masks, glows, 0, view.n, cell, cut);
      const rest = closed & ~(1 << cell);
      playOut(masks, glows, 0, cut[0], rest, casesLeft, 1, hist);
      playOut(masks, glows, cut[0], cut[1], rest, casesLeft, 1, hist);
      playOut(masks, glows, cut[1], cut[2], rest, casesLeft - 1, 1, hist);
      playOut(masks, glows, cut[2], view.n, rest, casesLeft - 1, 1, hist);
      return summarize(hist, spent);
    };

    if (certain) {
      // It has to be opened anyway, and its border is free information.
      const cell = lowBit(certain);
      return { best: { cell, source: 'certain', ...evaluate(cell) }, done: true, tried: 1, step: () => false };
    }

    count(view.masks, view.glows, 0, view.n, closed);
    const queue = [];
    for (let m = closed; m; m &= m - 1) {
      const c = lowBit(m);
      if (cCase[c] === 0 && (cGlow[c] === 0 || cGlow[c] === view.n)) continue;
      queue.push({ cell: c, badness: badness(c, view.n) });
    }
    queue.sort((a, b) => a.badness - b.badness || a.cell - b.cell);

    const search = {
      best: { cell: queue[0].cell, source: 'search', ...evaluate(queue[0].cell) },
      done: queue.length === 1,
      tried: 1,
      step() {
        if (search.done) return false;
        const candidate = { cell: queue[search.tried].cell, source: 'search' };
        Object.assign(candidate, evaluate(candidate.cell));
        if (score(candidate, goal) < score(search.best, goal) - 1e-9) search.best = candidate;
        search.tried++;
        search.done = search.tried >= queue.length;
        return !search.done;
      },
    };
    return search;
  }

  /** Convenience for tests, the benchmark and the worker: search to the end. */
  function recommend(cells, goal, spent, book) {
    const position = analyze(cells);
    if (position.status !== 'open') return null;
    const search = startSearch(position, goal, spent, book);
    while (search.step());
    return search.best;
  }

  /**
   * For a contradictory card: which cells were most likely entered wrong.
   * Takes the layouts that disagree with the fewest cells and counts where they disagree.
   * Returns [{ cell, share }] sorted by share; share is 0..1.
   */
  function findSuspects(cells, redItems = RED_ITEMS_PER_CARD) {
    const info = readCells(cells);
    const blame = new Float64Array(CELLS);
    let total = 0;
    let fewest = Infinity;
    for (let i = 0; i < TOTAL; i++) {
      const wrong = ((LAYOUTS[i] ^ info.cases) | (GLOW[i] ^ info.glow)) & info.opened;
      const size = popcount(wrong);
      if (size > fewest) continue;
      if (size < fewest) {
        fewest = size;
        total = 0;
        blame.fill(0);
      }
      total++;
      for (let m = wrong; m; m &= m - 1) blame[lowBit(m)]++;
    }
    if (fewest === 0) {
      // Cases are fine, so a red clue is wrong. Try every other value that says the same
      // about cases; the case odds stay as they are, so only the red items need a check.
      total = 0;
      for (let c = 0; c < CELLS; c++) {
        if (!cells[c]) continue;
        const trial = Array.from(cells);
        for (let code = 1; code <= CODES; code++) {
          const sameCase = (itemOf(code) === ITEM_CASE) === (itemOf(cells[c]) === ITEM_CASE);
          const sameGlow = (borderOf(code) === BORDER_OF_CASE) === (borderOf(cells[c]) === BORDER_OF_CASE);
          if (code === cells[c] || !sameCase || !sameGlow) continue;
          trial[c] = code;
          if (redPlacements(readCells(trial), redItems) > 0) blame[c]++;
        }
        total = Math.max(total, blame[c]);
      }
    }
    return Array.from(blame, (b, cell) => ({ cell, share: total ? b / total : 0 }))
      .filter((s) => s.share > 0)
      .sort((a, b) => b.share - a.share || a.cell - b.cell);
  }

  /** The border every cell would have on a fully known card. `items` holds ITEMS indexes. */
  function bordersFor(items) {
    return items.map((_, i) => {
      for (const { item, border } of BORDER_PRIORITY) {
        const kind = ITEMS.indexOf(item);
        for (let m = NEIGHBOURS[i]; m; m &= m - 1) {
          if (items[lowBit(m)] === kind) return BORDERS.indexOf(border);
        }
      }
      return BORDER_OF_NONE;
    });
  }

  const api = {
    ROWS, COLS, CELLS, CASES, ITEMS, BORDERS, BORDER_PRIORITY, RED_ITEMS_PER_CARD, OPENING_LIMIT, CODES, GOALS,
    ITEM_COMMON, ITEM_RED, ITEM_CASE, BORDER_OF_CASE, BORDER_OF_RED, BORDER_OF_NONE,
    LAYOUTS, GLOW, NEIGHBOURS, SYMMETRIES,
    codeOf, itemOf, borderOf, popcount, lowBit, neighboursOf,
    readCells, matching, redPlacements, analyze, cutShare, startSearch, recommend, findSuspects, bordersFor,
    decodeBook, findInBook, playBook, summarize, score,
    internals: { count, badness, quickPick, partition, playOut, cCase, cGlow, cBoth },
  };
  root.SnowSolver = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
