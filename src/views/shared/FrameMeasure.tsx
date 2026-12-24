"use client";

import { useState } from "react";
import type { MeasureResult } from "@/views/command-center/scene";
import styles from "./FrameMeasure.module.css";

/**
 * Frame-time diagnostic for the Operations World. It asks the scene to keep rendering for ten seconds
 * and reports the median, 95th and 99th percentile frame times only when the window stayed visible and
 * focused; any other run is labelled invalid and no frame rate is shown for it.
 */
export function FrameMeasure({ run, ready, onClose }: { run: (seconds: number) => Promise<MeasureResult>; ready: () => boolean; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MeasureResult | null>(null);
  const start = async () => {
    if (!ready()) return;
    setBusy(true);
    setResult(null);
    setResult(await run(10));
    setBusy(false);
  };
  return (
    <section className={styles.panel} aria-label="Frame time measurement">
      <div className={styles.head}>
        <h2>Frame time</h2>
        <button type="button" onClick={onClose} aria-label="Close frame time">
          Close
        </button>
      </div>
      <p className={styles.note}>Keep this window in front and visible. The scene renders for 10 seconds with a slow orbit, then reports frame times. Hidden or unfocused windows are throttled by the browser, so those runs are marked invalid.</p>
      <button type="button" className={styles.primary} onClick={start} disabled={busy}>
        {busy ? "Measuring…" : "Start 10 second measurement"}
      </button>
      {result ? (
        <div aria-live="polite">
          {!result.valid ? <p className={styles.warn}>Not a valid foreground measurement. {result.reason}</p> : null}
          {result.caution ? <p className={styles.warn}>{result.caution}</p> : null}
          {result.valid ? (
            <dl className={styles.stats}>
              <div><dt>Frames per second</dt><dd>{result.fps}</dd></div>
              <div><dt>Median frame</dt><dd>{result.frameMs.median} ms</dd></div>
              <div><dt>95th percentile</dt><dd>{result.frameMs.p95} ms</dd></div>
              <div><dt>99th percentile</dt><dd>{result.frameMs.p99} ms</dd></div>
              <div><dt>Longest frame</dt><dd>{result.frameMs.max} ms</dd></div>
              <div><dt>Render call (CPU)</dt><dd>{result.cpuMs.median} ms median</dd></div>
            </dl>
          ) : null}
          <p className={styles.note}>
            {result.frames} frames, {result.canvas.join(" by ")} px at {result.pixelRatio}x, {result.calls} draw calls, {result.triangles.toLocaleString("en-US")} triangles, {result.cameraMode} view{result.reducedMotion ? ", reduced motion" : ""}.
          </p>
          <button type="button" className={styles.link} onClick={() => void navigator.clipboard?.writeText(JSON.stringify(result, null, 2))}>
            Copy results as JSON
          </button>
        </div>
      ) : null}
    </section>
  );
}
