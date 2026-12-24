// Spaces out account re-checks without ever losing one: a request made too soon after the last
// run is delayed, and requests made while one is already waiting are folded into it. Dropping
// one instead would leave a refused person's data on screen.

export interface Clock {
  now: () => number;
  later: (run: () => void, ms: number) => void;
}

const REAL: Clock = { now: () => Date.now(), later: (run, ms) => void setTimeout(run, ms) };

export function spaced(run: () => void, gapMs: number, clock: Clock = REAL): () => void {
  let last = Number.NEGATIVE_INFINITY;
  let waiting = false;
  return () => {
    if (waiting) return;
    waiting = true;
    clock.later(
      () => {
        waiting = false;
        last = clock.now();
        run();
      },
      Math.max(0, last + gapMs - clock.now()),
    );
  };
}
