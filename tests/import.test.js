'use strict';
// Screenshot import on drawn boards. The game's own pictures are not in the repository,
// so this checks the geometry and colour logic, not accuracy on real screenshots
// (docs/RESEARCH.md says what was measured on those).

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/solver.js');
const I = require('../src/import.js');
const CARDS = require('./cards.json');

const ITEM = { g: S.ITEM_COMMON, R: S.ITEM_RED, O: S.ITEM_CASE };
const BORDER = { g: S.BORDER_OF_NONE, R: S.BORDER_OF_RED, O: S.BORDER_OF_CASE };
const BACKS = { g: [44, 43, 48], R: [66, 38, 46], O: [83, 56, 32] };
const DASHES = { g: [176, 176, 176], R: [254, 72, 94], O: [255, 149, 26] };
const CLOSED = {
  blue: { back: [45, 45, 98], dash: [150, 150, 200] },
  white: { back: [150, 152, 156], dash: [225, 228, 232] },
};

/** Draws a card: a night background, gradients, dashes 12% long with 6% gaps. */
function drawBoard({ width, height, x0, y0, pitch, card, closedLook, isOpen }) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const put = (x, y, c) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (Math.round(y) * width + Math.round(x)) * 4;
    data[i] = c[0];
    data[i + 1] = c[1];
    data[i + 2] = c[2];
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) put(x, y, [30 + 20 * Math.sin(x / 90), 30, 70 + 25 * Math.sin(y / 70)]);
  const cell = Math.round(pitch * I.CELL_TO_PITCH);
  const line = Math.max(2, Math.round(cell * 0.016));
  const expected = [];
  for (let i = 0; i < S.CELLS; i++) {
    const row = Math.floor(i / S.COLS);
    const col = i % S.COLS;
    const item = card.items[row][col];
    const border = card.borders[row][col];
    const open = isOpen(i);
    expected.push(open ? S.codeOf(ITEM[item], BORDER[border]) : 0);
    const back = open ? BACKS[item] : CLOSED[closedLook].back;
    const dash = open ? DASHES[border] : CLOSED[closedLook].dash;
    const inset = open ? 0 : Math.round(cell * I.INSET);
    const left = Math.round(x0 + col * pitch);
    const top = Math.round(y0 + row * pitch);
    for (let y = 0; y < cell; y++) {
      for (let x = 0; x < cell; x++) {
        const depth = Math.min(x, y, cell - 1 - x, cell - 1 - y);
        const alongEdge = x - inset < line || cell - 1 - x - inset < line ? y : x;
        const onDash = depth >= inset && depth < inset + line && (alongEdge / cell) % 0.18 < 0.12;
        const shade = 0.85 + (0.5 * y) / cell; // cells get lighter towards the bottom
        put(left + x, top + y, onDash ? dash : back.map((v) => v * shade));
      }
    }
  }
  return { image: { data, width, height }, expected };
}

for (const closedLook of ['blue', 'white']) {
  test(`a drawn board with ${closedLook} closed cells is found and read`, () => {
    const card = CARDS.full[1];
    const { image, expected } = drawBoard({
      width: 1600, height: 900, x0: 410, y0: 133, pitch: 118, card, closedLook, isOpen: (i) => i % 3 !== 1,
    });
    const found = I.locate(image);
    assert.ok(found, 'board not found');
    assert.ok(Math.abs(found.corners[0][0] - 410) < 4 && Math.abs(found.corners[0][1] - 133) < 4, String(found.corners[0]));
    assert.deepEqual(I.readBoard(image, found.corners).cells, expected);
  });
}

test('corners placed by hand are enough, without the search', () => {
  const card = CARDS.full[0];
  const pitch = 132;
  const { image, expected } = drawBoard({ width: 900, height: 760, x0: 40, y0: 50, pitch, card, closedLook: 'blue', isOpen: () => true });
  const x1 = 40 + pitch * (5 + I.CELL_TO_PITCH);
  const y1 = 50 + pitch * (4 + I.CELL_TO_PITCH);
  assert.deepEqual(I.readBoard(image, [[40, 50], [x1, 50], [x1, y1], [40, y1]]).cells, expected);
});

test('an empty picture has no board', () => {
  const image = { width: 800, height: 600, data: new Uint8ClampedArray(800 * 600 * 4).fill(90) };
  assert.equal(I.locate(image), null);
});
