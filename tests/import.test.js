'use strict';
// Screenshot import on drawn boards. The game's own pictures are not in the repository,
// so this checks the geometry and colour logic, not accuracy on real screenshots
// (docs/RESEARCH.md says what was measured on those).

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/solver.js');
const I = require('../src/import.js');
const CARDS = require('./cards.json');
const { drawBoard } = require('./draw-board.js');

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

test('an untouched card is found at many sizes, with the grid on the outer edges', () => {
  for (const pitch of [72, 90, 99, 118, 125, 137]) {
    const { image } = drawBoard({ width: 1200, height: 800, x0: 210, y0: 70, pitch, card: CARDS.full[0], closedLook: 'blue', isOpen: () => false });
    const found = I.locate(image);
    const [x, y] = found.corners[0];
    assert.ok(Math.abs(x - 210) < pitch * 0.02 && Math.abs(y - 70) < pitch * 0.02, `pitch ${pitch}: ${x}, ${y}`);
  }
});

test('a grid that is a little off says that it is not sure', () => {
  const pitch = 118;
  const { image } = drawBoard({ width: 1200, height: 800, x0: 210, y0: 70, pitch, card: CARDS.full[0], closedLook: 'blue', isOpen: () => true });
  const clear = (shift) => {
    const [x0, y0] = [210 + shift * pitch, 70 + shift * pitch];
    const x1 = x0 + pitch * (5 + I.CELL_TO_PITCH);
    const y1 = y0 + pitch * (4 + I.CELL_TO_PITCH);
    return I.readBoard(image, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]).stateSure.filter((s) => s >= 0.35).length;
  };
  assert.equal(clear(0), S.CELLS);
  assert.ok(clear(0.045) < 5, String(clear(0.045)));
});
