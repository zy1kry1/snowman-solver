// Runs inside a Blob worker, after solver.js, import.js and live.js.
// Asks the page for a frame, reads it, rests, asks again.
const read = SnowLive.createReader();
let canvas = null;
let pen = null;

function look(bitmap) {
  const { width, height } = bitmap;
  if (!canvas || canvas.width !== width || canvas.height !== height) {
    canvas = new OffscreenCanvas(width, height);
    pen = canvas.getContext('2d', { willReadFrequently: true });
  }
  pen.drawImage(bitmap, 0, 0);
  bitmap.close();
  const image = pen.getImageData(0, 0, width, height);
  const reading = read(image, performance.now());
  return { type: 'reading', reading, black: !reading && SnowLive.isBlack(image) };
}

self.onmessage = (event) => {
  if (event.data.bitmap) self.postMessage(look(event.data.bitmap));
  setTimeout(() => self.postMessage({ type: 'want' }), SnowLive.FRAME_MS);
};
self.postMessage({ type: 'want' });
