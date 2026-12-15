// Watching the game window (marked as a test on the page). The player picks the window in the browser's own
// dialog; frames are read in a worker on this page and never leave it. Nothing is ever sent
// to the game.
//
// createReader()  picture -> cells of the board, or null when there is no board to see.
// createSession() readings over time -> what to change on the card. A change counts only
//                 after several equal readings, and never overrides the player's own entry.
// connect()       the capture, the status bar and the small always-on-top window.
(function (root) {
  'use strict';

  const S = root.SnowSolver || (typeof require !== 'undefined' && require('./solver.js'));
  const I = root.SnowImport || (typeof require !== 'undefined' && require('./import.js'));

  // With fewer clear cells something covers the board, or it is no board at all, and nothing
  // is concluded from the frame.
  const { CLEAR, CLEAR_BOARD } = I;

  const FRAME_MS = 350;
  // The search for the board takes the better part of a second, so it is not run every frame.
  const SEARCH_MS = 2500;
  const MAX_WIDTH = 2560;
  // Narrower than this the cells get too small to read (about 60 px each).
  const SMALL_WIDTH = 1000;

  // Equal readings in a row before a cell is believed.
  const TO_OPEN = 2;
  const TO_CLOSE = 3;
  const TO_ASK = 4;
  const TO_CORRECT = 5;
  // This many cells reading differently from the page are not mistakes but another card.
  const TO_REPLACE = 3;
  // After this many frames without a board the player may have opened cells unseen.
  const LONG_GAP = 8;

  const UNREADABLE = -1; // opened, but the item or the border is not clear

  // --- Reading one frame ---------------------------------------------------------

  function createReader() {
    let corners = null;
    let width = 0;
    let height = 0;
    let searchAfter = 0;
    let improveAfter = 0;
    let last = null;

    const scan = (image, at) => {
      const reading = I.readBoard(image, at);
      reading.clear = I.countClear(reading);
      return reading;
    };

    return function read(image, now) {
      if (image.width !== width || image.height !== height) {
        ({ width, height } = image);
        corners = null;
        last = null;
        searchAfter = 0;
        improveAfter = 0;
      }
      let reading = corners && scan(image, corners);
      const visible = reading && reading.clear >= CLEAR_BOARD;
      if (visible && reading.clear < S.CELLS && now >= improveAfter) {
        improveAfter = now + SEARCH_MS;
        const nearby = I.improve(image, corners);
        const better = scan(image, nearby);
        if (better.clear > reading.clear) [corners, reading] = [nearby, better];
      }
      // Closing cells means a new card, so make sure first that the board did not just move.
      const closing = visible && last && last.cells.some((code, i) => code && !reading.cells[i]);
      if (visible && !closing) return (last = reading);
      if (!closing && now < searchAfter) return null;

      const started = performance.now();
      const found = I.locate(image);
      // Something like an inventory takes long to rule out. Rest twice that, the game needs
      // the processor too.
      const took = performance.now() - started;
      searchAfter = now + took + Math.max(SEARCH_MS, 2 * took);
      const fresh = found && scan(image, found.corners);
      // A failed search is no reason to doubt a board that reads well where it was.
      if (!fresh || fresh.clear < CLEAR_BOARD) return closing ? (last = reading) : null;
      corners = found.corners;
      return (last = fresh);
    };
  }

  /** A window the browser may not capture (exclusive full screen) comes out black. */
  function isBlack({ data }) {
    for (let i = 0; i < data.length; i += 4 * 997) if (data[i] > 12 || data[i + 1] > 12 || data[i + 2] > 12) return false;
    return true;
  }

  // --- From readings to the card ----------------------------------------------------

  const openedIn = (cells) => cells.map((code, i) => (code ? i : -1)).filter((i) => i >= 0);

  /** left: cells of a finished card the player already left but the game may still show. */
  function createSession(left = null, own = null, cells = null) {
    let runs; // per cell: what was read last and how many times in a row
    let seen; // this card's cells the screen has shown opened
    let manual; // cells the player set by hand, null where they did not
    let early; // set by hand while the screen goes on showing the cell closed
    let leaving = left && openedIn(left);
    let blind = Infinity; // frames without a board since the last fully settled one

    const stopRuns = () => { runs = Array.from({ length: S.CELLS }, () => ({ value: null, n: 0 })); };
    const newCard = () => {
      seen = new Array(S.CELLS).fill(false);
      manual = new Array(S.CELLS).fill(null);
      early = new Array(S.CELLS).fill(false);
    };
    stopRuns();
    newCard();
    if (own && cells) {
      manual = cells.map((code, i) => (code && own[i] ? code : null));
      seen = manual.map(Boolean);
    }

    const believed = ({ value, n }) =>
      value === null ? null : n >= (value === 0 ? TO_CLOSE : value === UNREADABLE ? TO_ASK : TO_OPEN) ? value : null;

    /**
     * cells is the card as the page has it. Returns { kind } and for 'update' and 'fresh'
     * also the new cells:
     *   hidden  no board in the frame, or something covers it
     *   same    nothing to change
     *   update  cells to add or correct; revealed = no closed cells are left on the screen,
     *           gap = the board was out of sight before this for longer than a moment
     *   fresh   the screen shows another card
     * All but 'hidden' carry doubts: opened cells the player has to name.
     */
    function observe(reading, cells) {
      if (!reading || reading.clear < CLEAR_BOARD) {
        stopRuns();
        blind++;
        return { kind: 'hidden' };
      }
      const view = runs.map((run, i) => {
        const value =
          reading.stateSure[i] < CLEAR ? null : reading.cells[i] === 0 ? 0 : reading.sure[i] < I.UNSURE_BELOW ? UNREADABLE : reading.cells[i];
        if (value === run.value) run.n++;
        else runs[i] = { value, n: 1 };
        return believed(runs[i]);
      });

      if (leaving) {
        if (!leaving.some((i) => view[i] === 0)) return { kind: 'same', doubts: [] };
        leaving = null;
      }
      const isOpen = (i) => view[i] !== null && view[i] !== 0;
      for (let i = 0; i < S.CELLS; i++) {
        if (isOpen(i)) seen[i] = true;
        if (manual[i] === null) continue;
        // Entered before the cell was opened, so most likely a slip: the opening decides.
        if (view[i] === 0) early[i] = true;
        else if (early[i] && isOpen(i)) manual[i] = null;
      }
      const gap = blind >= LONG_GAP;
      if (view.every((v) => v !== null)) blind = 0;

      // Cells the player entered ahead of the screen say nothing about a new card.
      const opened = [];
      for (let i = 0; i < S.CELLS; i++) if (cells[i] && (manual[i] === null || seen[i])) opened.push(i);
      const gone = opened.filter((i) => view[i] === 0);
      const kept = opened.filter(isOpen);
      const settled = gone.length + kept.length === opened.length;
      const fresh = () => {
        newCard();
        for (let i = 0; i < S.CELLS; i++) if (isOpen(i)) seen[i] = true;
        return { kind: 'fresh', cells: view.map((v) => (v > 0 ? v : 0)), doubts: doubtful(view, view) };
      };
      if (gone.length && settled && (kept.length === 0 || gone.length > 1)) return fresh();

      const steady = (i) => reading.clear === S.CELLS && runs[i].n >= TO_CORRECT;
      const other = opened.filter((i) => manual[i] === null && view[i] > 0 && view[i] !== cells[i]);
      // Add nothing until it is certain, or two cards get mixed.
      if (other.length >= TO_REPLACE) return other.every(steady) ? fresh() : { kind: 'same', doubts: [] };

      const next = cells.slice();
      for (let i = 0; i < S.CELLS; i++) {
        if (manual[i] !== null || view[i] === null || view[i] === UNREADABLE || view[i] === cells[i]) continue;
        // One stray cell against a card that otherwise matches was misread before.
        if (cells[i] === 0 || steady(i)) next[i] = view[i];
      }
      const doubts = doubtful(view, next);
      const changed = next.some((code, i) => code !== cells[i]);
      const revealed = !reading.cells.some((code, i) => code === 0 && reading.stateSure[i] >= CLEAR);
      return changed ? { kind: 'update', cells: next, doubts, revealed, gap } : { kind: 'same', doubts };
    }

    const doubtful = (view, cells) => {
      const list = [];
      view.forEach((v, i) => { if (v === UNREADABLE && manual[i] === null && !(cells[i] > 0)) list.push(i); });
      return list;
    };

    return {
      observe,
      /** The player entered, cleared or undid something on the same card. */
      playerChanged(before, after, undone = false) {
        after.forEach((code, i) => {
          if (code === before[i]) return;
          // Undo takes an entry back; it does not say that the cell is closed.
          manual[i] = undone && !code ? null : code;
          early[i] = false;
          runs[i] = { value: null, n: 0 };
        });
      },
      /**
       * The player started a new card. If the old one was finished, it may still be on the
       * screen, so wait until it goes away. A wait that is already on stays on.
       */
      playerLeft(cells, finished) {
        if (finished) leaving = openedIn(cells);
        newCard();
        stopRuns();
      },
      own: () => manual.slice(),
      /** After a pause: the same card and corrections, but anything may have happened. */
      resume(cells) {
        stopRuns();
        blind = Infinity;
        seen = cells.map(Boolean);
      },
    };
  }

  /**
   * How many cells the player paid for, when the game has revealed the rest of the card.
   * paid: cells known to be opened before the reveal; cases: the 4 cases, always paid for.
   * One case may have been missed, as it closes the card. With more the count is unknown.
   */
  function paidOpenings(paid, cases) {
    const missed = cases.filter((i) => !paid.includes(i)).length;
    return missed > 1 ? null : paid.length + missed;
  }

  // --- The page side -----------------------------------------------------------------

  const supported = () => Boolean(root.navigator && navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);

  function connect(page) {
    const { bar, dialog, openButton, toast, workerSource } = page;
    if (!supported()) {
      openButton.disabled = true;
      openButton.title = 'Этот браузер не умеет захватывать экран. Нужен Chrome, Edge или Firefox на компьютере.';
      return null;
    }

    dialog.innerHTML = `
      <h2 id="live-title">Слежение за экраном <span class="test-mark">тест</span></h2>
      <p>Функция проверена только на снимках игры, не в самой игре. Сверяйте отмеченное с картой.</p>
      <p>Выберите окно игры, и страница сама отметит открытые клетки. Картинка читается в браузере и никуда не отправляется. Открываете клетки только вы.</p>
      <p><b>EXBO этого не разрешала.</b> Про похожую программу для аукциона её сотрудник написал, что по сути она не запрещена, но возможен бан по пункту 4.1.5, и лучше так не делать. Про лотерею ответа нет. Риск для аккаунта ваш.</p>
      <p class="dim">Игру переключите в окно без рамки: в полноэкранном режиме кадр может быть чёрным.</p>
      <div class="row-buttons">
        <button type="button" data-act="start">Понимаю, выбрать окно</button>
        <button type="button" data-act="close" autofocus>Не надо</button>
      </div>`;
    bar.innerHTML = `
      <span class="live-dot" aria-hidden="true"></span>
      <span class="test-mark">тест</span>
      <span class="live-text" role="status"></span>
      <button type="button" data-act="window">Окошко</button>
      <button type="button" data-act="pause"></button>
      <button type="button" data-act="stop">Стоп</button>`;
    const text = bar.querySelector('.live-text');
    const pauseButton = bar.querySelector('[data-act=pause]');
    const windowButton = bar.querySelector('[data-act=window]');
    windowButton.hidden = !('documentPictureInPicture' in root);

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    let stream = null;
    let worker = null;
    let session = null;
    let paused = false;
    let everSeen = false;
    let small = null; // the always-on-top window

    function say(tone, message) {
      bar.dataset.tone = tone;
      if (text.textContent !== message) text.textContent = message;
      mirror();
    }

    async function start() {
      let picked;
      try {
        // Without a wished size a browser may hand out a picture too small to read.
        const size = { width: { ideal: 3840 }, height: { ideal: 2160 } };
        // A wish, not a limit: the game window reads better than the whole screen.
        picked = await navigator.mediaDevices.getDisplayMedia({ video: { ...size, displaySurface: 'window', frameRate: { max: 5 }, cursor: 'never' }, audio: false, selfBrowserSurface: 'exclude' });
      } catch (error) {
        if (error.name !== 'NotAllowedError') toast('Браузер не смог начать захват экрана.');
        return;
      }
      stop();
      stream = picked;
      stream.getVideoTracks()[0].addEventListener('ended', () => {
        if (stream !== picked) return;
        stop();
        toast('Слежение остановлено: захват окна закончился.');
      });
      video.srcObject = stream;
      video.play().catch(() => {});
      session = createSession(page.left(), page.own(), page.cells());
      paused = false;
      everSeen = false;
      const url = URL.createObjectURL(new Blob([workerSource()], { type: 'text/javascript' }));
      worker = new Worker(url);
      worker.onmessage = (event) => receive(event.data);
      worker.onerror = () => {
        stop();
        toast('Слежение остановлено из-за ошибки. Карта на месте.');
      };
      bar.hidden = false;
      openButton.disabled = true;
      document.documentElement.classList.add('live');
      showPause();
      say('search', 'Ищу карту на экране…');
    }

    function stop() {
      if (worker) worker.terminate();
      if (stream) for (const track of stream.getTracks()) track.stop();
      worker = null;
      stream = null;
      session = null;
      video.srcObject = null;
      bar.hidden = true;
      openButton.disabled = false;
      document.documentElement.classList.remove('live');
      if (small) small.close();
      page.setDoubts([]);
    }

    // The worker asks for every frame: its timer keeps running while the game covers this
    // page, and a page timer would be slowed down.
    async function receive(message) {
      if (message.type === 'want') {
        const asked = worker;
        let bitmap = null;
        try {
          if (!paused && video.readyState >= 2 && video.videoWidth) {
            const scale = Math.min(1, MAX_WIDTH / video.videoWidth);
            bitmap = await createImageBitmap(video, scale < 1 ? { resizeWidth: Math.round(video.videoWidth * scale), resizeHeight: Math.round(video.videoHeight * scale), resizeQuality: 'high' } : {});
          }
        } catch {
          bitmap = null; // the window was just closed or resized; the next frame will do
        }
        if (asked !== worker) return;
        worker.postMessage({ type: 'frame', bitmap }, bitmap ? [bitmap] : []);
        return;
      }
      if (paused || !session) return;
      if (message.black) {
        say('lost', 'Кадр чёрный. Переключите игру в окно без рамки.');
        return;
      }
      const result = session.observe(message.reading, page.cells());
      if (result.kind === 'hidden') {
        if (everSeen) say('lost', 'Карту не видно, жду.');
        else if (video.videoWidth < SMALL_WIDTH) say('lost', 'Карты не вижу. Окно игры маленькое, увеличьте его.');
        else say('search', 'Ищу карту на экране…');
        return;
      }
      everSeen = true;
      if (result.kind === 'fresh') page.fresh(result.cells);
      if (result.kind === 'update') page.update(result.cells, result.revealed, result.gap);
      page.setDoubts(result.doubts);
      say('seen', 'Вижу карту, отмечаю сам.');
    }

    function showPause() {
      pauseButton.textContent = paused ? 'Продолжить' : 'Пауза';
    }

    function pause(on, message) {
      paused = on;
      showPause();
      if (!on) session.resume(page.cells());
      page.setDoubts([]);
      say(on ? 'paused' : 'search', on ? message || 'На паузе.' : 'Смотрю на экран…');
    }

    // --- The always-on-top window: a picture of the board, nothing to press ---------

    async function openWindow() {
      if (small) {
        small.close();
        return;
      }
      let opened;
      try {
        opened = await root.documentPictureInPicture.requestWindow({ width: 300, height: 330 });
      } catch {
        toast('Браузер не дал открыть окошко.');
        return;
      }
      small = opened;
      small.document.head.append(document.querySelector('style').cloneNode(true));
      small.document.title = 'Снеговик';
      small.document.body.className = 'small-view';
      small.document.body.innerHTML = '<p class="hint"></p><div class="board"></div><p class="small-status"></p>';
      small.addEventListener('pagehide', () => { small = null; });
      mirror();
    }

    function mirror() {
      if (!small) return;
      const { document: view } = small;
      view.documentElement.dataset.theme = document.documentElement.dataset.theme;
      const hint = view.querySelector('.hint');
      hint.innerHTML = page.hint.innerHTML;
      hint.dataset.tone = page.hint.dataset.tone;
      for (const button of hint.querySelectorAll('button')) button.remove();
      view.querySelector('.board').innerHTML = [...page.board.children]
        .map((cell) => `<div class="${cell.className.replace('ignite', '')}" style="${cell.getAttribute('style') || ''}">${cell.innerHTML}</div>`)
        .join('');
      view.querySelector('.small-status').textContent = text.textContent;
    }

    openButton.addEventListener('click', () => (page.accepted() ? start() : dialog.showModal()));
    dialog.addEventListener('click', (event) => {
      const act = event.target.dataset && event.target.dataset.act;
      if (act === 'start') {
        dialog.close();
        page.accept();
        start();
      } else if (act === 'close') dialog.close();
    });
    bar.addEventListener('click', (event) => {
      const act = event.target.dataset && event.target.dataset.act;
      if (act === 'stop') stop();
      else if (act === 'pause') pause(!paused);
      else if (act === 'window') openWindow();
    });

    return {
      mirror,
      own: () => session && session.own(),
      playerChanged: (before, after, undone) => { if (session) session.playerChanged(before, after, undone); },
      playerLeft: (cells, finished) => { if (session) session.playerLeft(cells, finished); },
      /** Undo brought back another card, so the page and the screen disagree on purpose. */
      playerReturned: () => {
        if (!session) return;
        session = createSession(page.left(), page.own(), page.cells());
        if (!paused) pause(true, 'На паузе: вы вернули прошлую карту.');
      },
    };
  }

  const api = { createReader, createSession, paidOpenings, isBlack, connect, FRAME_MS };
  root.SnowLive = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
