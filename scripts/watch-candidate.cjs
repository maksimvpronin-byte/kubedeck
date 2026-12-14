// Benchmark-only candidate. After 3 s of silence neither the 1 s floor
// nor the burst ceiling constrains the first 350 ms timer. A second event
// cancels it through the production coalescer and uses its normal timing.
module.exports = function candidate(create, run, schedule, cancel, now, idleMs = 320) {
  let previous = -Infinity,
    quiet = false;
  const q = create(run, (fn, ms) => schedule(fn, quiet ? Math.min(idleMs, ms) : ms), cancel, now);
  return {
    requestRefresh() {
      const time = now();
      quiet = time - previous >= 3000;
      previous = time;
      q.requestRefresh();
    },
    stop: q.stop,
  };
};
