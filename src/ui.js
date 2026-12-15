// Page logic. The solver lives in solver.js and knows nothing about the page.
(function () {
  'use strict';

  const S = window.SnowSolver;
  const $ = (id) => document.getElementById(id);

  const STORE = 'snowman-solver.v2';
  const UNDO_LIMIT = 200;
  // The quick answer may still be replaced by a better one this long after it appears,
  // and only while the player has not touched anything.
  const SETTLE_MS = 350;
  const SCREEN_FIRST_MS = 1500; // keys pressed this soon after the screen marked a cell are dropped
  const FLAKES_PER_EMBER = 10;
  const MODES = {
    normal: { cost: 1 },
    turbo: { cost: 10 },
  };

  // Outcome pad: rows are items, columns are borders, keys 1-9 in reading order.
  const ROWS = [
    { item: S.ITEM_COMMON, css: 'common', name: 'обычный', cellName: 'обычный предмет' },
    { item: S.ITEM_RED, css: 'red', name: 'красный', cellName: 'красный предмет' },
    { item: S.ITEM_CASE, css: 'case', name: 'кейс', cellName: 'кейс' },
  ];
  const COLUMNS = [
    { border: S.BORDER_OF_NONE, css: 'gray', name: 'серая', cellName: 'серая граница' },
    { border: S.BORDER_OF_RED, css: 'red', name: 'красная', cellName: 'красная граница' },
    { border: S.BORDER_OF_CASE, css: 'orange', name: 'оранжевая', cellName: 'оранжевая граница' },
  ];
  const ITEM_CSS = [];
  const ITEM_CELL_NAME = [];
  for (const row of ROWS) { ITEM_CSS[row.item] = row.css; ITEM_CELL_NAME[row.item] = row.cellName; }
  const BORDER_CSS = [];
  const BORDER_CELL_NAME = [];
  for (const col of COLUMNS) { BORDER_CSS[col.border] = col.css; BORDER_CELL_NAME[col.border] = col.cellName; }

  const CRATE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8.5 12 4l9 4.5v8L12 21l-9-4.5z" fill="currentColor" fill-opacity=".25" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M3 8.5 12 13l9-4.5M12 13v8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="m7.5 6.2 9 4.5v3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
  const FRAME = '<svg class="frame" viewBox="0 0 100 100" aria-hidden="true"><rect x="4" y="4" width="92" height="92" rx="9"/></svg>';
  const FRAME_INSET = '<svg class="frame" viewBox="0 0 100 100" aria-hidden="true"><rect x="13" y="13" width="74" height="74" rx="5"/></svg>';

  const glyph = (item) =>
    item === S.ITEM_CASE ? `<span class="glyph">${CRATE}</span>` : `<span class="glyph-${ITEM_CSS[item]}"></span>`;

  const place = (cell) => `(${Math.floor(cell / S.COLS) + 1},${(cell % S.COLS) + 1})`;
  const number = (x, digits) => x.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const percent = (p) => (p > 0 && p < 0.01 ? 'меньше 1%' : `${Math.round(p * 100)}%`);

  /** Russian plural: plural(5, 'карта', 'карты', 'карт'). */
  function plural(n, one, few, many) {
    const d = Math.abs(n) % 100;
    if (d > 10 && d < 20) return many;
    if (d % 10 === 1) return one;
    if (d % 10 >= 2 && d % 10 <= 4) return few;
    return many;
  }

  // --- State -------------------------------------------------------------------

  const makeId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  /**
   * closedAt: openings when the 4th case was found. paid: the cells opened just before the
   * game revealed the rest. closing: the 4 cases and the count that go together. own: the
   * cells the player set by hand while the screen was watched. left: the finished card before
   * this one, which the game may still be showing.
   */
  function newCard(mode) {
    return { id: makeId(), mode, cells: new Array(S.CELLS).fill(0), started: new Date().toISOString(), expected: null, closedAt: null, countUnknown: false, paid: null, closing: null, own: null, left: null };
  }

  function load() {
    const clean = { card: newCard('normal'), undo: [], history: [], settings: { goal: 'mean', theme: 'auto', redItems: null, liveAccepted: false } };
    try {
      const saved = JSON.parse(localStorage.getItem(STORE));
      if (!saved || !validCells(saved.card && saved.card.cells)) return clean;
      return {
        card: { ...clean.card, ...saved.card },
        undo: Array.isArray(saved.undo) ? saved.undo.filter((c) => validCells(c.cells)) : [],
        history: Array.isArray(saved.history) ? saved.history.filter(validEntry) : [],
        settings: { ...clean.settings, ...saved.settings },
      };
    } catch {
      return clean;
    }
  }

  function save() {
    state.card.own = (live && live.own()) || state.card.own;
    try {
      localStorage.setItem(STORE, JSON.stringify(state));
    } catch {
      // Private mode or a full store: the page still works, it just forgets on reload.
    }
  }

  const validCells = (cells) =>
    Array.isArray(cells) && cells.length === S.CELLS && cells.every((c) => Number.isInteger(c) && c >= 0 && c <= S.CODES);
  const validList = (list) => Array.isArray(list) && list.every((c) => Number.isInteger(c) && c >= 0 && c < S.CELLS);
  const validEntry = (e) =>
    e && typeof e.id === 'string' && MODES[e.mode] && (e.openings === null || (Number.isInteger(e.openings) && e.openings >= S.CASES && e.openings <= S.CELLS)) && validList(e.cases) && validList(e.reds);

  const state = load();
  const books = {};
  const bookFor = (goal) => (books[goal] = books[goal] || S.decodeBook(window.SnowBook[goal]()));

  // What the current card looks like to the solver. Rebuilt by think().
  let position = null;
  let best = null; // numbers for the recommended cell
  let better = null; // found after the highlight settled
  let recommended = -1;
  let selected = -1;
  let touched = false;
  let shownAt = 0;
  let suspects = [];
  let doubts = []; // opened on the screen, but the screen reader could not name them
  let live = null;
  let screenAt = -Infinity; // when the screen reader last changed the card
  let request = 0;

  // --- Background search -------------------------------------------------------

  let worker = null;
  try {
    const source = ['solver-src', 'book-src', 'worker-src'].map((id) => $(id).textContent).join('\n;\n');
    worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
    worker.onmessage = (event) => {
      const { id, best: found } = event.data;
      if (id !== request) return;
      if (found.cell === recommended) {
        best = found;
        better = null;
      } else if (!touched && performance.now() - shownAt < SETTLE_MS) {
        if (selected === recommended) selected = found.cell;
        recommended = found.cell;
        best = found;
      } else {
        better = found;
      }
      render();
    };
    worker.onerror = () => { worker = null; };
  } catch {
    worker = null; // The quick answer is still good: about 0.06 embers worse on average.
  }

  // --- Thinking ----------------------------------------------------------------

  /** Rebuild everything that depends on the cells. Call after every change of the card. */
  function think() {
    const { card, settings } = state;
    request++;
    better = null;
    suspects = [];
    position = S.analyze(card.cells, settings.redItems);
    const openings = S.popcount(position.info.opened);

    if (position.status === 'open') {
      const search = S.startSearch(position, settings.goal, openings, bookFor(settings.goal));
      best = search.best;
      recommended = best.cell;
      selected = recommended;
      touched = false;
      shownAt = performance.now();
      if (openings === 0) card.expected = best.mean;
      if (!search.done) {
        if (worker) worker.postMessage({ id: request, cells: card.cells, goal: settings.goal, spent: openings, redItems: settings.redItems });
        else while (search.step() && performance.now() - shownAt < 60) best = search.best;
        recommended = best.cell;
        selected = recommended;
      }
    } else {
      best = null;
      recommended = -1;
      if (position.status === 'conflict') {
        suspects = S.findSuspects(card.cells, settings.redItems).filter((s) => s.share >= 0.5).slice(0, 4);
        if (suspects.length && !suspects.some((s) => s.cell === selected)) selected = suspects[0].cell;
      }
    }
    doubts = doubts.filter((cell) => !card.cells[cell]);
    if (doubts.length) selected = doubts[0];
    remember(openings);
    save();
    render();
  }

  /** Keep the history entry of this card in step with its cells. */
  function remember(openings) {
    const { card, history } = state;
    const at = history.findIndex((e) => e.id === card.id);
    if (position.status !== 'done') {
      // A mistake among the revealed cells does not reopen a card that was closed.
      const found = cellsWith(S.ITEM_CASE).length;
      const revealed = card.paid || openings + doubts.length === S.CELLS;
      if (position.status === 'conflict' && card.closedAt !== null && (found === S.CASES || (found > S.CASES && revealed))) return;
      card.closedAt = null;
      if (at >= 0) history.splice(at, 1);
      return;
    }
    // Cells added after the 4th case are records for the history, not embers.
    // The same 4 cases after a slip was put right mean the same closing; another 4 mean that
    // the earlier closing was a mistake.
    const cases = cellsWith(S.ITEM_CASE);
    if (!card.closing && card.closedAt !== null) card.closing = { cases, count: card.closedAt }; // saved by an older version
    if (!card.closing || card.closing.cases.join() !== cases.join()) {
      const count = window.SnowLive.paidOpenings(card.paid || openedOnScreen(), cases);
      if (count === null) card.countUnknown = true;
      card.closing = { cases, count: count === null ? openings : count };
    }
    card.closedAt = card.closing.count;
    const entry = {
      id: card.id,
      mode: card.mode,
      date: card.started,
      openings: card.countUnknown ? null : card.closedAt,
      expected: card.expected,
      cases,
      reds: cellsWith(S.ITEM_RED),
    };
    if (at >= 0) history[at] = entry;
    else history.push(entry);
  }

  /** Opened cells, with those the player has not named yet. */
  function openedOnScreen() {
    return [...state.card.cells.keys()].filter((i) => state.card.cells[i] || doubts.includes(i));
  }

  function cellsWith(item) {
    const list = [];
    state.card.cells.forEach((code, i) => { if (code && S.itemOf(code) === item) list.push(i); });
    return list;
  }

  // --- Actions -----------------------------------------------------------------

  function pushUndo() {
    state.undo.push(JSON.parse(JSON.stringify(state.card)));
    if (state.undo.length > UNDO_LIMIT) state.undo.shift();
  }

  function report(code) {
    if (selected < 0 || state.card.cells[selected] === code) return;
    // The screen has just entered a cell and the highlight moved on, so this press was most
    // likely meant for that same cell.
    if (!touched && !doubts.length && performance.now() - screenAt < SCREEN_FIRST_MS) return;
    const before = state.card.cells.slice();
    pushUndo();
    state.card.cells[selected] = code;
    if (live) live.playerChanged(before, state.card.cells);
    think();
  }

  function clearCell() {
    if (selected < 0 || !state.card.cells[selected]) return;
    const cell = selected;
    const before = state.card.cells.slice();
    pushUndo();
    state.card.cells[cell] = 0;
    if (live) live.playerChanged(before, state.card.cells);
    think();
    select(cell);
  }

  function undo() {
    if (!state.undo.length) return;
    const left = state.card;
    state.card = state.undo.pop();
    if (live && left.id === state.card.id) live.playerChanged(left.cells, state.card.cells, true);
    else if (live) live.playerReturned();
    hideToast();
    think();
  }

  /** Back to that card, however many cells were entered on the one after it. */
  function bringBack(id) {
    if (!state.undo.some((card) => card.id === id)) return;
    while (state.undo[state.undo.length - 1].id !== id) state.undo.pop();
    undo();
  }

  function freshCard(cells) {
    if (live) live.playerLeft(state.card.cells, state.card.closedAt !== null);
    startCard(cells);
  }

  function startCard(cells) {
    const started = state.card.cells.some(Boolean);
    const finished = state.card.closedAt !== null;
    const unfinished = started && !finished;
    const { id } = state.card;
    if (started) pushUndo();
    const left = finished ? state.card.cells : state.card.left;
    state.card = newCard(state.card.mode);
    doubts = [];
    screenAt = -Infinity;
    if (!cells) state.card.left = left;
    else {
      state.card.cells = cells;
      // The game reveals the whole card once it is closed, so a screenshot of a finished
      // card does not say how many cells the player paid for.
      state.card.countUnknown = S.analyze(cells, state.settings.redItems).status === 'done';
    }
    think();
    if (unfinished) toast('Прошлая карта не закрыта, в истории её нет.', 'Вернуть', () => bringBack(id));
  }

  /**
   * The screen reader saw newly opened cells. revealed: no closed cells are left there.
   * gap: the board was out of sight before, so cells may have been opened unseen.
   */
  function updateFromScreen(cells, revealed, gap) {
    const { card } = state;
    const added = cells.filter((code, i) => code && !card.cells[i]).length;
    pushUndo();
    // Many cells at once means the game is revealing the card. It may do so before the
    // 4th case is read, so what was paid for is written down now.
    const revealing = revealed ? added > 1 : added > 2 && !gap && position.found + doubts.length >= S.CASES - 1;
    if (revealing && !card.paid) card.paid = gap ? [] : openedOnScreen();
    card.left = null;
    card.cells = cells;
    think();
    screenAt = performance.now();
  }

  function setDoubts(list) {
    if (list.join() === doubts.join()) return;
    const added = list.some((cell) => !doubts.includes(cell));
    const dropped = doubts.includes(selected) && !list.includes(selected);
    doubts = list;
    if (added || (dropped && doubts.length)) selected = doubts[0];
    else if (dropped && recommended >= 0) selected = recommended;
    render();
  }

  function select(cell) {
    selected = cell;
    touched = true;
    render();
  }

  function moveSelection(dRow, dCol) {
    const from = selected < 0 ? 0 : selected;
    const row = (Math.floor(from / S.COLS) + dRow + S.ROWS) % S.ROWS;
    const col = ((from % S.COLS) + dCol + S.COLS) % S.COLS;
    select(row * S.COLS + col);
    board.children[selected].focus({ preventScroll: true });
  }

  // --- Rendering ---------------------------------------------------------------

  const board = $('board');
  for (let i = 0; i < S.CELLS; i++) {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.setAttribute('role', 'gridcell');
    cell.addEventListener('click', () => select(i));
    board.append(cell);
  }

  const pad = $('outcomes');
  const caption = (className, text) => {
    const node = document.createElement('span');
    node.className = className;
    node.textContent = text;
    node.setAttribute('aria-hidden', 'true'); // the buttons carry full names
    pad.append(node);
  };
  caption('pad-col', 'граница:');
  for (const col of COLUMNS) caption('pad-col', col.name);
  ROWS.forEach((row, r) => {
    caption('pad-row', row.name);
    COLUMNS.forEach((col, c) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'outcome';
      button.dataset.code = S.codeOf(row.item, col.border);
      button.setAttribute('aria-label', `${row.cellName}, ${col.cellName}`);
      button.innerHTML = `<span class="mini i-${row.css} b-${col.css}">${FRAME}${glyph(row.item)}</span><span class="key" aria-hidden="true">${r * COLUMNS.length + c + 1}</span>`;
      button.addEventListener('click', () => report(Number(button.dataset.code)));
      pad.append(button);
    });
  });
  const outcomeButtons = [...pad.querySelectorAll('.outcome')];

  function renderCell(i) {
    const node = board.children[i];
    const code = state.card.cells[i];
    const chance = position.caseChance[i];
    const open = position.status === 'open';
    const classes = ['cell'];
    let html;
    let label = `Строка ${Math.floor(i / S.COLS) + 1}, столбец ${(i % S.COLS) + 1}: `;
    if (code) {
      const item = S.itemOf(code);
      const border = S.borderOf(code);
      classes.push('open', `i-${ITEM_CSS[item]}`, `b-${BORDER_CSS[border]}`);
      html = FRAME + glyph(item);
      label += `${ITEM_CELL_NAME[item]}, ${BORDER_CELL_NAME[border]}`;
    } else {
      classes.push('closed');
      if (!open) {
        html = FRAME_INSET;
        label += 'закрыта';
      } else if (chance === 1) {
        classes.push('certain');
        html = `${FRAME_INSET}<span class="pct">кейс</span>`;
        label += 'закрыта, здесь точно кейс';
      } else if (chance === 0) {
        classes.push('impossible');
        html = `${FRAME_INSET}<span class="pct">0</span>`;
        label += 'закрыта, кейса нет';
      } else {
        const shown = chance < 0.01 ? '&lt;1' : Math.round(chance * 100);
        html = `${FRAME_INSET}<span class="pct">${shown}<small>%</small></span><span class="meter"><i></i></span>`;
        label += `закрыта, шанс кейса ${percent(chance)}`;
      }
      if (i === recommended && !doubts.length) {
        classes.push('rec');
        label += ', рекомендуется открыть';
      }
    }
    if (i === selected) classes.push('sel');
    const suspect = suspects.some((s) => s.cell === i);
    if (suspect) {
      classes.push('suspect');
      label += ', возможно введено неверно';
    }
    if (doubts.includes(i)) {
      classes.push('doubt');
      label += ', на экране открыта, но не прочиталась';
    }
    const wasRec = node.classList.contains('rec');
    const className = classes.join(' ');
    if (node.dataset.html !== html) {
      node.innerHTML = html;
      node.dataset.html = html;
    }
    if (node.dataset.base !== className) {
      node.className = className;
      node.dataset.base = className;
      if (!wasRec && classes.includes('rec')) node.classList.add('ignite');
    }
    node.style.setProperty('--p', chance);
    node.setAttribute('aria-label', label);
    node.setAttribute('aria-selected', String(i === selected));
    node.tabIndex = i === selected || (selected < 0 && i === 0) ? 0 : -1;
  }

  /** Which outcomes of the selected cell fit the rest of the card. */
  function possibleOutcomes() {
    if (selected < 0) return () => true;
    const cells = state.card.cells.slice();
    cells[selected] = 0;
    const view = S.matching(S.readCells(cells));
    if (view.n === 0) return () => true;
    const { count, cCase, cGlow, cBoth } = S.internals;
    count(view.masks, view.glows, 0, view.n, 1 << selected);
    const both = cBoth[selected];
    const seen = [view.n - cCase[selected] - cGlow[selected] + both, cGlow[selected] - both, cCase[selected] - both, both];
    return (code) => seen[(S.itemOf(code) === S.ITEM_CASE ? 2 : 0) + (S.borderOf(code) === S.BORDER_OF_CASE ? 1 : 0)] > 0;
  }

  function hintText() {
    const { cells, mode } = state.card;
    const cost = MODES[mode].cost;
    if (position.status === 'done') {
      const next = '<button type="button" class="next" data-act="fresh">Новая карта</button>';
      if (state.card.countUnknown) return ['done', `<span>Карта закрыта. Число открытий по снимку не узнать, в историю пойдут только предметы.</span>${next}`];
      const n = state.card.closedAt;
      const embers = cost > 1 ? ` (${number(n * cost, 0)} угольков)` : '';
      return ['done', `<span>Карта закрыта за <b>${n} ${plural(n, 'открытие', 'открытия', 'открытий')}</b>${embers}.</span>${next}`];
    }
    if (position.status === 'conflict') {
      const list = suspects.map((s) => place(s.cell)).join(', ');
      return ['warn', `<span>Такой карты не бывает. ${list ? `Проверьте ${suspects.length > 1 ? 'клетки' : 'клетку'} <b>${list}</b>` : 'Проверьте открытые клетки'} или отмените последний ввод.</span>`];
    }
    if (doubts.length) {
      return ['warn', `<span>Не разобрал ${doubts.length > 1 ? 'клетки' : 'клетку'} <b>${doubts.map(place).join(', ')}</b>. Нажмите, что открылось в ${place(doubts.includes(selected) ? selected : doubts[0])}.</span>`];
    }
    if (selected !== recommended && selected >= 0) {
      const back = `Совет: ${place(recommended)}.`;
      if (cells[selected]) return ['plain', `<span>Выбрана открытая клетка ${place(selected)}: нажмите, что в ней на самом деле. ${back}</span>`];
      const chance = position.caseChance[selected];
      const cut = S.cutShare(position, selected);
      const what = chance === 0 && cut === 0 ? 'кейса нет, и она ничего не подскажет' : `шанс кейса ${percent(chance)}, отсекает ${percent(cut)} вариантов`;
      return ['plain', `<span>Выбрана ${place(selected)}: ${what}. ${back}</span>`];
    }
    if (position.caseChance[recommended] === 1) {
      return ['rec', `<span>Откройте <span class="warm">${place(recommended)}</span>: там точно кейс.</span>`];
    }
    const chance = percent(position.caseChance[recommended]);
    const cut = percent(S.cutShare(position, recommended));
    const more = better ? ` <button type="button" class="better" data-cell="${better.cell}">Чуть лучше ${place(better.cell)}</button>` : '';
    return ['rec', `<span>Откройте <span class="warm">${place(recommended)}</span>: шанс кейса ${chance}, отсекает ${cut} вариантов.${more}</span>`];
  }

  function render() {
    for (let i = 0; i < S.CELLS; i++) renderCell(i);

    const possible = possibleOutcomes();
    for (const button of outcomeButtons) {
      const code = Number(button.dataset.code);
      button.classList.toggle('unlikely', !possible(code));
      button.disabled = selected < 0;
    }

    const [tone, html] = hintText();
    const hint = $('hint');
    if (hint.innerHTML !== html) hint.innerHTML = html;
    hint.dataset.tone = tone;

    const { card } = state;
    const cost = MODES[card.mode].cost;
    const openings = card.closedAt !== null ? card.closedAt : S.popcount(position.info.opened) + doubts.length;
    $('s-found').textContent = `${position.found} из ${S.CASES}`;
    $('s-found').classList.toggle('warm', position.found > 0);
    const counted = position.status !== 'done' || !card.countUnknown;
    $('s-cost').textContent = counted ? number(openings * cost, 0) : '?';
    $('s-left').textContent = best ? `≈ ${number(best.mean * cost, cost > 1 ? 0 : 1)}` : position.status === 'done' ? '0' : '?';
    $('s-flakes').textContent = counted ? number(openings * cost * FLAKES_PER_EMBER, 0) : '?';

    $('undo').disabled = state.undo.length === 0;
    $('clear').disabled = selected < 0 || !card.cells[selected];
    for (const button of $('modes').children) button.setAttribute('aria-checked', String(button.dataset.mode === card.mode));
    renderHistory();
    if (live) live.mirror();
  }

  let historyDrawn = '';
  function renderHistory() {
    const { history } = state;
    const what = $('h-what').value;
    const key = JSON.stringify([history, what]);
    if (key === historyDrawn) return;
    historyDrawn = key;

    const summary = $('h-summary');
    if (!history.length) {
      summary.textContent = 'Закрытые карты сохраняются здесь сами. Пока ни одной.';
    } else {
      const mean = (list, f) => list.reduce((sum, e) => sum + f(e), 0) / list.length;
      const counted = history.filter((e) => e.openings !== null);
      const timed = counted.filter((e) => e.expected);
      const fit = counted.filter((e) => e.openings <= S.OPENING_LIMIT).length;
      summary.textContent =
        `${history.length} ${plural(history.length, 'карта', 'карты', 'карт')}` +
        (counted.length ? `, в среднем ${number(mean(counted, (e) => e.openings), 2)} открытий на карту` : ', число открытий неизвестно') +
        (timed.length ? ` (ожидалось ${number(mean(timed, (e) => e.expected), 2)})` : '') +
        (counted.length ? `. Не больше 10 открытий: ${fit} из ${counted.length}.` : '.');
    }

    const counts = new Array(S.CELLS).fill(0);
    for (const entry of history) for (const cell of entry[what]) counts[cell]++;
    const top = Math.max(1, ...counts);
    $('heat').innerHTML = counts.map((n, i) => `<span style="--h:${n / top}" title="${place(i)}: ${n}">${n || ''}</span>`).join('');
    $('h-export').disabled = $('h-clear').disabled = !history.length;
  }

  // --- Toast -------------------------------------------------------------------

  let toastTimer = 0;
  function toast(text, actionName, action) {
    const node = $('toast');
    node.textContent = text;
    if (action) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = actionName;
      button.addEventListener('click', () => { hideToast(); action(); });
      node.append(button);
    }
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 8000);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    $('toast').hidden = true;
  }

  // --- History file ------------------------------------------------------------

  const FILE_FORMAT = 'snowman-solver-history';

  function exportHistory() {
    const data = JSON.stringify({ format: FILE_FORMAT, version: 1, rows: S.ROWS, cols: S.COLS, cards: state.history }, null, 1);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    link.download = `snowman-history-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  async function importHistory(file) {
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      data = null;
    }
    if (!data || data.format !== FILE_FORMAT || !Array.isArray(data.cards)) {
      toast('Это не файл истории помощника.');
      return;
    }
    const known = new Set(state.history.map((e) => e.id));
    const added = data.cards.filter((e) => validEntry(e) && !known.has(e.id));
    const before = state.history.slice();
    state.history.push(...added);
    save();
    render();
    const n = added.length;
    if (n) toast(`${plural(n, 'Добавлена', 'Добавлены', 'Добавлено')} ${n} ${plural(n, 'карта', 'карты', 'карт')}.`, 'Отменить', () => restoreHistory(before));
    else toast('Все карты из файла уже есть в истории.');
  }

  function restoreHistory(list) {
    state.history = list;
    save();
    render();
  }

  // --- Wiring ------------------------------------------------------------------

  $('undo').addEventListener('click', undo);
  $('clear').addEventListener('click', clearCell);
  $('fresh').addEventListener('click', () => freshCard());
  $('hint').addEventListener('click', (event) => {
    const { cell, act } = event.target.dataset;
    if (cell) select(Number(cell));
    if (act === 'fresh') freshCard();
  });

  $('modes').addEventListener('click', (event) => {
    const mode = event.target.dataset.mode;
    if (!mode) return;
    state.card.mode = mode;
    remember(S.popcount(position.info.opened));
    save();
    render();
  });

  $('menu').addEventListener('click', () => {
    const side = $('side');
    side.hidden = !side.hidden;
    $('menu').setAttribute('aria-expanded', String(!side.hidden));
    if (!side.hidden) side.scrollIntoView({ block: 'start' });
  });

  const goal = $('goal');
  goal.value = state.settings.goal;
  goal.addEventListener('change', () => { state.settings.goal = goal.value; think(); });

  const reds = $('reds');
  reds.value = state.settings.redItems === null ? '' : String(state.settings.redItems);
  reds.addEventListener('change', () => { state.settings.redItems = reds.value === '' ? null : Number(reds.value); think(); });

  const theme = $('theme');
  const applyTheme = () => { document.documentElement.dataset.theme = state.settings.theme; };
  theme.value = state.settings.theme;
  applyTheme();
  theme.addEventListener('change', () => { state.settings.theme = theme.value; applyTheme(); save(); });

  $('h-what').addEventListener('change', renderHistory);
  $('h-export').addEventListener('click', exportHistory);
  $('h-import').addEventListener('change', (event) => {
    if (event.target.files[0]) importHistory(event.target.files[0]);
    event.target.value = '';
  });
  $('h-clear').addEventListener('click', () => {
    const before = state.history.slice();
    state.history = [];
    save();
    render();
    toast('История очищена.', 'Вернуть', () => restoreHistory(before));
  });

  // Physical keys, so they work in the Russian layout too.
  const ARROWS = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  document.addEventListener('keydown', (event) => {
    if (event.target.closest('select, input, textarea, dialog')) return;
    if (event.code === 'KeyZ' && !event.altKey) {
      event.preventDefault();
      undo();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const digit = /^(?:Digit|Numpad)(\d)$/.exec(event.code);
    if (digit) {
      const n = Number(digit[1]);
      if (n === 0) clearCell();
      else report(Number(outcomeButtons[n - 1].dataset.code));
    } else if (event.code === 'Delete' || event.code === 'Backspace') {
      clearCell();
    } else if (event.code === 'KeyN') {
      if (!event.repeat) freshCard();
    } else if (ARROWS[event.code]) {
      moveSelection(...ARROWS[event.code]);
    } else {
      return;
    }
    event.preventDefault();
  });

  if (window.SnowImport) {
    window.SnowImport.connect({
      toast,
      openButton: $('import-open'),
      dialog: $('import'),
      cover: $('drop-cover'),
      cellHtml: (code) => (code ? FRAME + glyph(S.itemOf(code)) : FRAME_INSET),
      cellClass: (code) => (code ? `cell open i-${ITEM_CSS[S.itemOf(code)]} b-${BORDER_CSS[S.borderOf(code)]}` : 'cell closed'),
      accept: (cells) => freshCard(cells),
    });
  }

  if (window.SnowLive) {
    const source = (id) => $(id).textContent;
    live = window.SnowLive.connect({
      toast,
      openButton: $('live-open'),
      dialog: $('live-dialog'),
      bar: $('live-bar'),
      hint: $('hint'),
      board,
      workerSource: () => ['solver-src', 'import-src', 'live-src', 'live-worker-src'].map(source).join('\n;\n'),
      accepted: () => state.settings.liveAccepted,
      accept: () => { state.settings.liveAccepted = true; save(); },
      cells: () => state.card.cells,
      left: () => state.card.left,
      own: () => state.card.own,
      update: updateFromScreen,
      fresh: startCard,
      setDoubts,
    });
  }

  think();
})();
