// Screenshot import. Reads a picture the player pasted or dropped; nothing leaves the page.
//
// locate()    finds the board: 6x5 square cells with a fixed cell-to-pitch ratio.
// readBoard() reads every cell: opened cells have the dashed frame on their outer edge,
//             closed ones have it inside; the dash colour is the border, the background
//             colour is the item. Pictures on the items are never looked at.
// connect()   is the dialog. The player always confirms the result.
(function (root) {
  'use strict';

  const S = root.SnowSolver || (typeof require !== 'undefined' && require('./solver.js'));

  // Measured on 2026 screenshots: 122 of 132 px and 163 of 176 px.
  const CELL_TO_PITCH = 0.925;
  // The closed frame is inset by about 6 of 122 px.
  const INSET = 0.05;
  const SEARCH_WIDTH = 640;
  const UNSURE_BELOW = 0.35;
  // 2026 screenshots score 32 to 66; pictures without a 2026 board stayed below 34 and
  // read as nonsense. Below this the player places the corners by hand.
  const BOARD_SCORE = 25;
  // How alike the four sides of a cell's frame have to be, see ring().
  const EVEN_FROM = 0.1;
  const EVEN_FULL = 0.4;
  // What settle() tries: cell sizes first as found, then up to 3% off, and places up to 10%
  // of a cell away. Corner cells and the middle show best whether a grid fits.
  const SETTLE_SIZES = [0, 0.01, -0.01, 0.02, -0.02, 0.03, -0.03];
  const SETTLE_REACH = [5, 0.02];
  const PROBES = [0, 5, 14, 24, 29];
  // Cells that read clearly on a real board: all 30. A grid one column or row off gives 25.
  const CLEAR = 0.35;
  const CLEAR_BOARD = 28;
  // A shared desktop may show another board, such as this page, so more than one place is tried.
  const PLACES = 3;
  // The dialog searches on the page itself, which does not respond meanwhile.
  const DIALOG_SEARCH_MS = 1500;
  // Reading was reliable from about 60 px per cell; smaller pictures get a warning.
  const SMALL_CELL = 60;

  // --- Colour --------------------------------------------------------------------

  function hueSat(r, g, b) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    if (d === 0) return { hue: 0, sat: 0, max };
    const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { hue: h * 60, sat: d / max, max };
  }

  /** How far a value is inside a range, from 0 at the threshold to 1. */
  const margin = (value, threshold, full) => Math.max(0, Math.min(1, (value - threshold) / (full - threshold)));

  /**
   * 'none' (gray), 'red' or 'orange', with a confidence 0..1. Coloured and gray are told
   * apart by saturation, red and orange by hue (degrees, red is around 0).
   */
  function nameColour([r, g, b], satThreshold, split) {
    const { hue, sat, max } = hueSat(r, g, b);
    const signed = hue > 180 ? hue - 360 : hue;
    const warm = max > 0 && signed > -50 && signed < 80;
    if (!warm || sat < satThreshold) {
      return { name: 'none', sure: warm ? margin(satThreshold - sat, 0, satThreshold * 0.5) : 1 };
    }
    // Past 45 degrees it is yellow: a blended orange or a player's marker over the frame.
    const sure = Math.min(margin(sat, satThreshold, satThreshold * 1.6), margin(Math.abs(signed - split), 0, 8), margin(60 - signed, 0, 15));
    return { name: signed < split ? 'red' : 'orange', sure };
  }

  // --- Finding the board -----------------------------------------------------------

  /** Grayscale copy, box-averaged down to at most SEARCH_WIDTH wide. */
  function shrink(image) {
    const scale = Math.max(1, image.width / SEARCH_WIDTH);
    const width = Math.floor(image.width / scale);
    const height = Math.floor(image.height / scale);
    const gray = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      const y0 = Math.floor(y * scale);
      const y1 = Math.max(y0 + 1, Math.floor((y + 1) * scale));
      for (let x = 0; x < width; x++) {
        const x0 = Math.floor(x * scale);
        const x1 = Math.max(x0 + 1, Math.floor((x + 1) * scale));
        let sum = 0;
        for (let v = y0; v < y1; v++) {
          for (let u = x0; u < x1; u++) {
            const i = (v * image.width + u) * 4;
            sum += image.data[i] + image.data[i + 1] + image.data[i + 2];
          }
        }
        gray[y * width + x] = sum / (3 * (y1 - y0) * (x1 - x0));
      }
    }
    return { gray, width, height, scale };
  }

  /**
   * Best position of the 6x5 grid, as { corners, score }. corners are the outer corners of
   * the board: top left, top right, bottom right, bottom left. Axis-aligned; the player can
   * drag them for a tilted photo.
   */
  function locate(image, limit = Infinity) {
    const { gray, width, height, scale } = shrink(image);
    // Running sums of edge strength, so one grid line costs one subtraction.
    // Strength is capped: a long faint cell edge should beat a short bright one.
    const cap = 24;
    const down = new Float32Array((width + 1) * (height + 1)); // vertical edges, summed along y
    const along = new Float32Array((width + 1) * (height + 1)); // horizontal edges, summed along x
    const w = width + 1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const dx = x > 0 ? Math.min(cap, Math.abs(gray[i] - gray[i - 1])) : 0;
        const dy = y > 0 ? Math.min(cap, Math.abs(gray[i] - gray[i - width])) : 0;
        down[(y + 1) * w + x] = down[y * w + x] + dx;
        along[y * w + x + 1] = along[y * w + x] + dy;
      }
    }
    const column = (x, y0, y1) => down[y1 * w + x] - down[y0 * w + x];
    const row = (y, x0, x1) => along[y * w + x1] - along[y * w + x0];
    // An edge may fall between two pixels, so look at the stronger of two neighbours,
    // and compare with lines in the middle of the cells, where there should be no edge.
    const score = (x0, y0, pitch) => {
      const cell = pitch * CELL_TO_PITCH;
      const right = Math.round(x0 + 5 * pitch + cell);
      const bottom = Math.round(y0 + 4 * pitch + cell);
      if (right >= width || bottom >= height) return -1;
      const top = Math.round(y0);
      const left = Math.round(x0);
      let sum = 0;
      let weakest = Infinity;
      for (let k = 0; k < 6; k++) {
        const a = Math.round(x0 + k * pitch);
        const b = Math.round(x0 + k * pitch + cell);
        const m = Math.round(x0 + k * pitch + cell * 0.2);
        const value =
          Math.max(column(a, top, bottom), column(a + 1, top, bottom)) +
          Math.max(column(b, top, bottom), column(Math.min(b + 1, width - 1), top, bottom)) -
          2 * column(m, top, bottom);
        sum += value / (bottom - top);
        weakest = Math.min(weakest, value / (bottom - top));
      }
      for (let k = 0; k < 5; k++) {
        const a = Math.round(y0 + k * pitch);
        const b = Math.round(y0 + k * pitch + cell);
        const m = Math.round(y0 + k * pitch + cell * 0.2);
        const value =
          Math.max(row(a, left, right), row(a + 1, left, right)) +
          Math.max(row(b, left, right), row(Math.min(b + 1, height - 1), left, right)) -
          2 * row(m, left, right);
        sum += value / (right - left);
        weakest = Math.min(weakest, value / (right - left));
      }
      return sum / 11 + weakest; // every line has to be there
    };

    const smallest = 18;
    const largest = Math.min(width / (5 + CELL_TO_PITCH), height / (4 + CELL_TO_PITCH));
    const rough = [];
    let top = BOARD_SCORE;
    for (let pitch = smallest; pitch <= largest; pitch *= 1.012) {
      const maxX = width - pitch * (5 + CELL_TO_PITCH);
      const maxY = height - pitch * (4 + CELL_TO_PITCH);
      // Steps of 2 miss nothing: score() looks at two neighbouring pixels for every line.
      for (let y0 = 0; y0 <= maxY; y0 += 2) {
        for (let x0 = 0; x0 <= maxX; x0 += 2) {
          const value = score(x0, y0, pitch);
          if (value < top * 0.6 || value < BOARD_SCORE) continue;
          rough.push({ score: value, x0, y0, pitch });
          top = Math.max(top, value);
        }
      }
    }
    rough.sort((p, q) => q.score - p.score);

    // Fine search on the full picture around the rough answers, the strongest first.
    // A tilted or stretched picture never reads clearly, and what settle() makes of it may be
    // a whole row off, so its answer counts only when it is a clear board.
    const until = now() + limit;
    const at = (corners, score) => ({ corners, score, clear: countClear(readBoard(image, corners)) });
    let best = null;
    const tried = [];
    for (const place of rough) {
      const middle = [place.x0 + place.pitch * 2.96, place.y0 + place.pitch * 2.46];
      if (tried.some((m) => Math.hypot(m[0] - middle[0], m[1] - middle[1]) < place.pitch * 1.5)) continue;
      tried.push(middle);
      const fine = refine(image, place.x0 * scale, place.y0 * scale, place.pitch * scale, scale);
      let found = at(cornersOf(fine), place.score);
      if (found.clear < S.CELLS) {
        const better = at(settle(image, fine, { until }), place.score);
        if (better.clear >= CLEAR_BOARD) found = better;
      }
      if (!best || found.clear >= CLEAR_BOARD) best = found;
      if (found.clear >= CLEAR_BOARD || tried.length === PLACES || now() > until) break;
    }
    return best;
  }

  const now = () => performance.now();
  const countClear = (reading) => reading.stateSure.filter((sure) => sure >= CLEAR).length;

  function cornersOf({ x0, y0, pitch }) {
    const x1 = x0 + pitch * (5 + CELL_TO_PITCH);
    const y1 = y0 + pitch * (4 + CELL_TO_PITCH);
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  }

  /**
   * Closed cells have a second frame inside, and the strongest lines may be a mix of the two:
   * a few percent away from the board, with a wrong cell size, or a whole row off. If the
   * cells do not read clearly, try what is around and keep the grid where most of them do.
   */
  function settle(image, grid, { sizes = SETTLE_SIZES, reach: [steps, size] = SETTLE_REACH, until = Infinity } = {}) {
    const clarity = (at, only) => readBoard(image, cornersOf(at), only).stateSure.reduce((sum, sure) => sum + sure, 0);
    const moved = ({ x0, y0, pitch }, dx, dy) => ({ x0: x0 + dx * pitch, y0: y0 + dy * pitch, pitch });
    const around = (from, reach, step, only) => {
      let found = { value: -1, at: from };
      for (let dy = -reach; dy <= reach && now() < until; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          const at = moved(from, dx * step, dy * step);
          const value = clarity(at, only);
          // Among equals the one closest to the start, so a good grid stays where it is.
          const far = dx * dx + dy * dy;
          if (value > found.value || (value === found.value && far < found.far)) found = { value, at, far };
        }
      }
      return found;
    };

    const enough = S.CELLS - 1;
    let best = { value: clarity(grid), at: grid };
    for (const change of sizes) {
      if (best.value > enough || now() > until) return cornersOf(best.at);
      // Grow or shrink around the middle of the board.
      const pitch = grid.pitch * (1 + change);
      const from = { x0: grid.x0 - change * grid.pitch * 2.96, y0: grid.y0 - change * grid.pitch * 2.46, pitch };
      const found = around(around(from, steps, size, PROBES).at, 1, size / 2);
      if (found.value > best.value) best = found;
    }
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      if (best.value > enough || best.value < S.CELLS / 2 || now() > until) break;
      const found = around(moved(best.at, dx, dy), 1, size / 2);
      if (found.value > best.value) best = found;
    }
    return cornersOf(best.at);
  }

  /** A grid that was good enough for closed cells may be a little off for opened ones. */
  function improve(image, corners) {
    const [[x0, y0], [x1]] = corners;
    return settle(image, { x0, y0, pitch: (x1 - x0) / (5 + CELL_TO_PITCH) }, { sizes: [0, 0.01, -0.01, 0.02, -0.02], reach: [2, 0.01] });
  }

  /** Nudge the grid so that its lines sit on the strongest edges of the full-size picture. */
  function refine(image, x0, y0, pitch, reach) {
    const { data, width, height } = image;
    const luma = (x, y) => {
      const i = (y * width + x) * 4;
      return data[i] + data[i + 1] + data[i + 2];
    };
    const xs = new Float32Array(width);
    const ys = new Float32Array(height);
    const right = Math.min(width - 1, Math.round(x0 + pitch * 5.925));
    const bottom = Math.min(height - 1, Math.round(y0 + pitch * 4.925));
    for (let y = Math.max(1, Math.round(y0)); y < bottom; y += 2) {
      for (let x = Math.max(1, Math.round(x0 - 2 * reach - 2)); x < Math.min(width - 1, right + 2 * reach + 2); x++) {
        xs[x] += Math.min(120, Math.abs(luma(x, y) - luma(x - 1, y)));
      }
    }
    for (let x = Math.max(1, Math.round(x0)); x < right; x += 2) {
      for (let y = Math.max(1, Math.round(y0 - 2 * reach - 2)); y < Math.min(height - 1, bottom + 2 * reach + 2); y++) {
        ys[y] += Math.min(120, Math.abs(luma(x, y) - luma(x, y - 1)));
      }
    }
    const at = (profile, position) => {
      const i = Math.floor(position);
      const f = position - i;
      return (profile[i] || 0) * (1 - f) + (profile[i + 1] || 0) * f;
    };
    let best = { value: -1, x0, y0, pitch };
    const span = Math.ceil(reach * 1.5) + 1;
    for (let p = pitch * 0.985; p <= pitch * 1.015; p += pitch * 0.001) {
      const cell = p * CELL_TO_PITCH;
      let bx = { value: -1 };
      let by = { value: -1 };
      for (let d = -span; d <= span; d += 0.5) {
        let vx = 0;
        let vy = 0;
        for (let k = 0; k < 6; k++) vx += at(xs, x0 + d + k * p) + at(xs, x0 + d + k * p + cell);
        for (let k = 0; k < 5; k++) vy += at(ys, y0 + d + k * p) + at(ys, y0 + d + k * p + cell);
        if (vx > bx.value) bx = { value: vx, at: x0 + d };
        if (vy > by.value) by = { value: vy, at: y0 + d };
      }
      if (bx.value + by.value > best.value) best = { value: bx.value + by.value, x0: bx.at, y0: by.at, pitch: p };
    }
    return best;
  }

  // --- Reading the cells -------------------------------------------------------------

  /** Maps board coordinates (0..1, 0..1) to the picture through the four corners. */
  function perspective(corners) {
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = corners;
    const dx1 = x1 - x2;
    const dx2 = x3 - x2;
    const sx = x0 - x1 + x2 - x3;
    const dy1 = y1 - y2;
    const dy2 = y3 - y2;
    const sy = y0 - y1 + y2 - y3;
    const det = dx1 * dy2 - dx2 * dy1;
    const g = (sx * dy2 - dx2 * sy) / det;
    const h = (dx1 * sy - sx * dy1) / det;
    const a = x1 - x0 + g * x1;
    const b = x3 - x0 + h * x3;
    const d = y1 - y0 + g * y1;
    const e = y3 - y0 + h * y3;
    return (u, v) => {
      const q = g * u + h * v + 1;
      return [(a * u + b * v + x0) / q, (d * u + e * v + y0) / q];
    };
  }

  const ALL_CELLS = Array.from({ length: S.CELLS }, (_, i) => i);

  const median = (list) => {
    const sorted = list.slice().sort((p, q) => p - q);
    return sorted[sorted.length >> 1];
  };
  const quantile = (list, q) => {
    const sorted = list.slice().sort((p, r) => p - r);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  };

  /**
   * Reads all cells, or only the listed ones.
   * Returns solver codes (0 = closed) and confidences 0..1 per cell: sure covers the whole
   * code, stateSure only whether the cell is opened or closed. A real board has a high
   * stateSure everywhere; with the grid a few percent off, or on another picture, it is
   * near 0 almost everywhere.
   */
  function readBoard(image, corners, only = ALL_CELLS) {
    const { data, width, height } = image;
    const map = perspective(corners);
    const boardWidth = 5 + CELL_TO_PITCH; // in pitches
    const boardHeight = 4 + CELL_TO_PITCH;
    const pixelsPerCell = (Math.hypot(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]) / boardWidth) * CELL_TO_PITCH;

    const sample = (col, row, s, t) => {
      const [x, y] = map((col + s * CELL_TO_PITCH) / boardWidth, (row + t * CELL_TO_PITCH) / boardHeight);
      const px = Math.max(0, Math.min(width - 1, Math.round(x - 0.5)));
      const py = Math.max(0, Math.min(height - 1, Math.round(y - 0.5)));
      const i = (py * width + px) * 4;
      return [data[i], data[i + 1], data[i + 2]];
    };
    const light = (c) => c[0] + c[1] + c[2];

    /**
     * Walk around the cell at a depth range and keep the brightest pixel across the band.
     * Dashes show as light/dark steps within a short stretch, unlike a background gradient,
     * so contrast is the typical range inside windows one dash and one gap long.
     */
    const ring = (col, row, from, to) => {
      const steps = Math.max(24, Math.round(pixelsPerCell * 0.7));
      const window = Math.max(4, Math.round(steps * 0.22));
      const depths = [];
      for (let d = from; d <= to + 1e-9; d += Math.max(0.004, 0.8 / pixelsPerCell)) depths.push(d);
      const points = [];
      const ranges = [];
      const sides = [];
      for (let side = 0; side < 4; side++) {
        const lights = [];
        for (let k = 0; k < steps; k++) {
          const t = 0.1 + (0.8 * (k + 0.5)) / steps;
          let top = null;
          for (const d of depths) {
            const [s, v] = side === 0 ? [t, d] : side === 1 ? [1 - d, t] : side === 2 ? [t, 1 - d] : [d, t];
            const c = sample(col, row, s, v);
            if (!top || light(c) > light(top)) top = c;
          }
          points.push(top);
          lights.push(light(top));
        }
        const own = [];
        for (let k = 0; k + window <= steps; k += window >> 1) {
          const part = lights.slice(k, k + window);
          own.push(Math.max(...part) - Math.min(...part));
        }
        ranges.push(...own);
        sides.push(median(own));
      }
      const limit = quantile(points.map(light), 0.65);
      const bright = points.filter((c) => light(c) >= limit);
      const colour = [0, 1, 2].map((j) => median(bright.map((c) => c[j])));
      // Dashes on all four sides give about 1, a frame that is only half on its place about 0.
      return { contrast: median(ranges) / 3, colour, evenness: Math.min(...sides) / (Math.max(...sides) + 1) };
    };

    /**
     * Item background: patches near three corners; the fourth holds the amount badge. When
     * the patches differ in colour, something like a tooltip covers a part of the cell.
     */
    const background = (col, row) => {
      const middle = (list) => [0, 1, 2].map((j) => median(list.map((c) => c[j])));
      const list = [];
      const names = new Set();
      for (const [cs, ct] of [[0.13, 0.13], [0.87, 0.13], [0.13, 0.87]]) {
        const patch = [];
        for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) patch.push(sample(col, row, cs + a * 0.02, ct + b * 0.02));
        names.add(nameItem(middle(patch)).name);
        list.push(...patch);
      }
      return { back: middle(list), covered: names.size > 1 };
    };

    const nameItem = (colour) => nameColour(colour, 0.27, 12);

    const cells = [];
    const sure = [];
    const stateSure = [];
    for (const cell of only) {
      const row = Math.floor(cell / S.COLS);
      const col = cell % S.COLS;
      const outer = ring(col, row, -0.008, 0.022);
      const inner = ring(col, row, INSET - 0.016, INSET + 0.02);
      const openness = (outer.contrast - inner.contrast) / (outer.contrast + inner.contrast + 12);
      const { back, covered } = background(col, row);
      // No opened cell is blue, so a blue one is closed even when its dashes are blurred.
      const tint = hueSat(...back);
      const blue = tint.sat > 0.35 && tint.hue > 210 && tint.hue < 265;
      if (openness < 0 || blue) {
        cells.push(0);
        sure.push(blue ? 1 : margin(-openness, 0, 0.3));
        stateSure.push(Math.min(margin(-openness, 0, 0.3), margin(inner.evenness, EVEN_FROM, EVEN_FULL)));
        continue;
      }
      stateSure.push(Math.min(margin(openness, 0, 0.3), margin(outer.evenness, EVEN_FROM, EVEN_FULL)));
      const item = nameItem(back);
      // In a small or compressed picture the thin dashes blend with the cell behind them.
      // Taking the cell colour away leaves the hue of the dashes.
      const border = nameColour(outer.colour.map((c, j) => c - back[j]), 0.16, 3);
      cells.push(S.codeOf(
        item.name === 'orange' ? S.ITEM_CASE : item.name === 'red' ? S.ITEM_RED : S.ITEM_COMMON,
        border.name === 'orange' ? S.BORDER_OF_CASE : border.name === 'red' ? S.BORDER_OF_RED : S.BORDER_OF_NONE,
      ));
      sure.push(covered ? 0 : Math.min(margin(openness, 0, 0.3), border.sure, item.sure));
    }
    return { cells, sure, stateSure };
  }

  // --- The dialog --------------------------------------------------------------------

  function connect(page) {
    const { dialog, cover, openButton, toast, accept, cellHtml, cellClass } = page;
    dialog.innerHTML = `
      <h2 id="import-title">Карта со снимка <small>бета</small></h2>
      <div class="import-body">
        <div>
          <canvas width="16" height="9"></canvas>
          <p class="dim">Если сетка легла мимо клеток, перетащите четыре угла на углы поля.</p>
        </div>
        <div>
          <div class="preview" role="img" aria-label="Распознанная карта"></div>
          <p class="verdict" role="status"></p>
          <div class="row-buttons">
            <button type="button" data-act="accept">Всё верно, перенести</button>
            <button type="button" data-act="retry">Найти поле заново</button>
            <button type="button" data-act="file">Другой снимок</button>
            <button type="button" data-act="close">Закрыть</button>
          </div>
        </div>
      </div>
      <input type="file" accept="image/*" hidden>`;
    const canvas = dialog.querySelector('canvas');
    const preview = dialog.querySelector('.preview');
    const verdict = dialog.querySelector('.verdict');
    const picker = dialog.querySelector('input');
    const pen = canvas.getContext('2d');
    let picture = null; // what is drawn
    let image = null; // its pixels
    let corners = null;
    let result = null;
    let held = -1;
    let misplaced = false;
    let offGrid = false; // found, but the cells do not read clearly

    async function open(blob) {
      let bitmap;
      try {
        bitmap = await createImageBitmap(blob);
      } catch {
        toast('Не получилось открыть картинку. Нужен обычный снимок экрана, PNG или JPG.');
        return;
      }
      const scale = Math.min(1, 2560 / bitmap.width);
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      picture = bitmap;
      pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
      image = pen.getImageData(0, 0, canvas.width, canvas.height);
      if (!dialog.open) dialog.showModal();
      preview.innerHTML = '';
      verdict.textContent = 'Ищу поле на снимке…';
      setTimeout(find, 30); // let the picture appear first
    }

    function find() {
      const found = locate(image, DIALOG_SEARCH_MS);
      const { width: w, height: h } = canvas;
      misplaced = !found;
      offGrid = Boolean(found) && found.clear < CLEAR_BOARD;
      corners = found ? found.corners : [[w * 0.3, h * 0.2], [w * 0.7, h * 0.2], [w * 0.7, h * 0.8], [w * 0.3, h * 0.8]];
      read();
    }

    function read() {
      result = readBoard(image, corners);
      const position = S.analyze(result.cells);
      const unclear = result.sure.map((s) => s < UNSURE_BELOW);
      if (position.status === 'conflict') {
        for (const suspect of S.findSuspects(result.cells)) if (suspect.share >= 0.5) unclear[suspect.cell] = true;
      }
      preview.innerHTML = result.cells
        .map((code, i) => `<span class="${cellClass(code)}${unclear[i] ? ' unsure' : ''}">${cellHtml(code)}</span>`)
        .join('');
      if (misplaced) {
        verdict.textContent = 'Поле само не нашлось. Перетащите четыре угла на углы поля, и карта прочитается снова.';
        draw();
        return;
      }
      const cellSize = ((corners[1][0] - corners[0][0]) / (5 + CELL_TO_PITCH)) * CELL_TO_PITCH;
      const opened = result.cells.filter(Boolean).length;
      const unsure = unclear.filter(Boolean).length;
      verdict.textContent =
        (offGrid ? 'Сетка могла лечь мимо клеток, проверьте углы. ' : '') +
        (position.status === 'conflict' ? 'Такой карты не бывает: сверьте клетки и углы сетки. ' : '') +
        (cellSize < SMALL_CELL ? 'Снимок мелкий, цвета границ могли прочитаться неверно. ' : '') +
        `Открыто клеток: ${opened}. ` +
        (unsure ? `Под вопросом: ${unsure}, они отмечены знаком «?». ` : '') +
        'Сверьте с игрой. Отдельную клетку можно исправить после переноса.';
      draw();
    }

    function draw() {
      pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
      const map = perspective(corners);
      const unit = canvas.width / 400;
      pen.lineWidth = Math.max(1, unit * 0.8);
      pen.strokeStyle = '#8ccfea';
      const line = (points) => {
        pen.beginPath();
        points.forEach(([x, y], i) => (i ? pen.lineTo(x, y) : pen.moveTo(x, y)));
        pen.closePath();
        pen.stroke();
      };
      for (let row = 0; row < S.ROWS; row++) {
        for (let col = 0; col < S.COLS; col++) {
          const [u0, u1] = [col, col + CELL_TO_PITCH].map((x) => x / (5 + CELL_TO_PITCH));
          const [v0, v1] = [row, row + CELL_TO_PITCH].map((y) => y / (4 + CELL_TO_PITCH));
          line([map(u0, v0), map(u1, v0), map(u1, v1), map(u0, v1)]);
        }
      }
      for (const [x, y] of corners) {
        pen.beginPath();
        pen.arc(x, y, unit * 5, 0, Math.PI * 2);
        pen.fillStyle = 'rgba(140, 207, 234, 0.45)';
        pen.fill();
        pen.stroke();
      }
    }

    const toCanvas = (event) => {
      const box = canvas.getBoundingClientRect();
      return [((event.clientX - box.left) * canvas.width) / box.width, ((event.clientY - box.top) * canvas.height) / box.height];
    };
    canvas.addEventListener('pointerdown', (event) => {
      if (!corners) return;
      const [x, y] = toCanvas(event);
      const distance = corners.map(([cx, cy]) => Math.hypot(cx - x, cy - y));
      const nearest = distance.indexOf(Math.min(...distance));
      if (distance[nearest] > canvas.width / 10) return;
      held = nearest;
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (held < 0) return;
      corners[held] = toCanvas(event);
      draw();
    });
    const release = () => {
      if (held < 0) return;
      held = -1;
      misplaced = false;
      offGrid = false;
      read();
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);

    dialog.addEventListener('click', (event) => {
      const act = event.target.dataset && event.target.dataset.act;
      if (act === 'accept') {
        dialog.close();
        accept(result.cells);
      } else if (act === 'retry') find();
      else if (act === 'file') picker.click();
      else if (act === 'close') dialog.close();
    });
    picker.addEventListener('change', () => {
      if (picker.files[0]) open(picker.files[0]);
      picker.value = '';
    });
    openButton.addEventListener('click', () => picker.click());

    const imageIn = (transfer) => transfer && [...transfer.files].find((f) => f.type.startsWith('image/'));
    document.addEventListener('paste', (event) => {
      const file = imageIn(event.clipboardData);
      if (!file) return;
      event.preventDefault();
      open(file);
    });
    document.addEventListener('dragover', (event) => {
      if (![...event.dataTransfer.types].includes('Files')) return;
      event.preventDefault();
      cover.hidden = false;
    });
    document.addEventListener('dragleave', (event) => {
      if (!event.relatedTarget) cover.hidden = true;
    });
    document.addEventListener('drop', (event) => {
      cover.hidden = true;
      if (![...event.dataTransfer.types].includes('Files')) return;
      event.preventDefault();
      const file = imageIn(event.dataTransfer);
      if (file) open(file);
      else toast('Это не картинка. Перетащите снимок экрана, PNG или JPG.');
    });
  }

  const api = { locate, improve, readBoard, countClear, connect, CELL_TO_PITCH, INSET, UNSURE_BELOW, CLEAR, CLEAR_BOARD };
  root.SnowImport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
