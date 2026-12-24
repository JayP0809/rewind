"use client";

import type { ActivityAction, EventClip } from "@/rewind/activity/activity";
import type { ActivityStatus } from "@/views/command-center/scene";
import { Icon } from "./Icon";
import { Popover } from "./Popover";
import styles from "./ActivityBar.module.css";

/** Plain-language status for the activity controls. Visual state only. */
export function activityLine(status: ActivityStatus, clips: readonly EventClip[]): string {
  const clip = clips.find((c) => c.id === status.clipId);
  const running = clip && status.clipState === "running";
  if (running && status.reducedMotion) return `${clip.title}: still frame. Replays post nothing.`;
  if (status.reducedMotion) return "Reduced motion: people and vehicles are shown still.";
  if (!status.playing) return running ? `Paused during ${clip.title}.` : "Activity paused.";
  if (running) return `Replaying ${clip.title}. Replays post nothing.`;
  if (clip && status.clipState === "finished") return `${clip.title} replay finished.`;
  return status.ambient ? "Decorative. Records nothing." : "Ambient activity off.";
}

/**
 * Compact activity controls. Pause stays visible (moving content needs a way to
 * stop it); replays and the ambient switch wait behind one button.
 */
export function ActivityBar({
  status,
  clips,
  onAction,
  hidden = false,
}: {
  status: ActivityStatus;
  clips: readonly EventClip[];
  onAction: (action: ActivityAction) => void;
  hidden?: boolean;
}) {
  if (hidden) return null;
  const paused = !status.playing;
  const replaying = status.clipId !== null && status.clipState === "running";
  return (
    <section className={styles.bar} aria-label="Warehouse activity">
      <button
        type="button"
        className={styles.icon}
        onClick={() => onAction({ type: paused ? "play" : "pause" })}
        aria-label={paused ? "Resume activity" : "Pause activity"}
        disabled={status.reducedMotion}
        title={status.reducedMotion ? "Motion is reduced by your system setting" : undefined}
      >
        <Icon name={paused ? "play" : "pause"} size={16} />
      </button>
      <Popover label="Movements" icon="truck" side="top" align="start" className={styles.more}>
        {clips.map((clip) => (
          <button
            key={clip.id}
            type="button"
            className={styles.replay}
            onClick={() => onAction({ type: "replay", clipId: clip.id })}
            aria-label={`Replay ${clip.title}`}
          >
            <Icon name={clip.kind === "delivery" ? "truck" : "arrowRight"} size={16} />
            <span>Replay {clip.kind === "delivery" ? "delivery" : "dispatch"}</span>
            <span className={styles.txn}>{clip.eventId}</span>
          </button>
        ))}
        <button
          type="button"
          className={styles.toggle}
          aria-pressed={status.ambient}
          onClick={() => onAction({ type: "setAmbient", on: !status.ambient })}
        >
          <Icon name="people" size={16} />
          <span>Ambient activity</span>
        </button>
        <p className={styles.note}>Decorative. Records nothing.</p>
      </Popover>
      {/* Visible only while it says something new; always announced. */}
      <p className={replaying || paused ? styles.status : styles.statusQuiet} aria-live="polite">
        {activityLine(status, clips)}
      </p>
    </section>
  );
}
