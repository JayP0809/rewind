// Frame-time summary for the Operations World diagnostic. Pure, so the rules
// for a valid foreground measurement can be tested. A run counts as a frame
// rate only if the page stayed visible and focused for the whole run and
// enough frames arrived; otherwise the numbers are reported as invalid.

export interface FrameRun {
  /** Time between consecutive frames, milliseconds. */
  deltas: number[];
  /** CPU time of each render call, milliseconds. */
  cpu: number[];
  hidden: boolean;
  unfocused: boolean;
}

export interface FrameSummary {
  valid: boolean;
  reason: string | null;
  /** A note that does not invalidate the run. */
  caution: string | null;
  frames: number;
  fps: number;
  frameMs: { median: number; p95: number; p99: number; max: number };
  cpuMs: { median: number; p95: number };
}

export const MIN_FRAMES = 30;

const round = (v: number) => Math.round(v * 100) / 100;
export const percentile = (sorted: readonly number[], p: number): number => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]! : 0);

export function summarizeFrames(run: FrameRun): FrameSummary {
  const d = [...run.deltas].sort((a, b) => a - b);
  const c = [...run.cpu].sort((a, b) => a - b);
  const median = percentile(d, 0.5);
  const tooFew = d.length < MIN_FRAMES;
  const locked30 = d.length > 0 && Math.abs(median - 1000 / 30) < 0.6 && percentile(d, 0.95) - median < 1.5;
  const capped60 = d.length > 0 && Math.abs(median - 1000 / 60) < 0.8 && percentile(d, 0.95) - median < 1.5;
  return {
    valid: !run.hidden && !run.unfocused && !tooFew,
    reason: run.hidden
      ? "The page was hidden during the measurement; browsers throttle background tabs, so these numbers are not frame rates."
      : run.unfocused
        ? "The window did not have focus for the whole measurement, so the browser may have throttled it; these are not foreground frame rates."
        : tooFew
          ? "Too few frames were recorded."
          : null,
    caution: locked30
      ? "Frames arrived on an exact 30 Hz cadence. That can be a real limit but is also what power saving or a throttled window looks like; repeat with the window in front."
      : capped60
        ? "Frames arrived at about 60 Hz. That may be the display or browser frame-rate cap, so the scene may have headroom this run cannot show."
        : null,
    frames: d.length,
    fps: d.length ? round(1000 / median) : 0,
    frameMs: { median: round(median), p95: round(percentile(d, 0.95)), p99: round(percentile(d, 0.99)), max: round(d[d.length - 1] ?? 0) },
    cpuMs: { median: round(percentile(c, 0.5)), p95: round(percentile(c, 0.95)) },
  };
}
