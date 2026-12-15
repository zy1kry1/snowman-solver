// Runs inside a Blob worker, after solver.js and book.js.
// Refines the quick recommendation in small slices so a newer card can interrupt it.
const books = {};
let current = 0;

function bookFor(goal) {
  if (!books[goal]) books[goal] = SnowSolver.decodeBook(SnowBook[goal]());
  return books[goal];
}

self.onmessage = (event) => {
  const { id, cells, goal, spent, redItems } = event.data;
  current = id;
  const position = SnowSolver.analyze(cells, redItems);
  if (position.status !== 'open') return;
  const search = SnowSolver.startSearch(position, goal, spent, bookFor(goal));
  const tick = () => {
    if (current !== id) return;
    const until = performance.now() + 25;
    while (!search.done && performance.now() < until) search.step();
    self.postMessage({ id, best: search.best, done: search.done, tried: search.tried });
    if (!search.done) setTimeout(tick, 0);
  };
  tick();
};
