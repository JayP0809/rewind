"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import dynamic from "next/dynamic";
import { PlanView } from "@/views/command-center/PlanView";
import { Icon } from "@/views/shared/Icon";
import type { StudyTheme } from "@/lib/prefs";
import { Actions, Frame, useReducedMotion, useWebgl } from "./kit";
import { landingHub } from "./hub";
import { filmSentences, landingStory } from "./story";
import type { FilmCamera } from "./Film3D";
import styles from "./Cinematic.module.css";

// The 3D engine is most of this page's code. It loads after the words, buttons and film controls have painted.
const Film3D = dynamic(() => import("./Film3D"), { ssr: false });

const SHOTS = ["Recorded twice", "The shelf disagrees", "Rewound"] as const;
const SHOT_MS = 6000;

/** The public landing page. */
export function Cinematic({ bare, instant = false }: { bare: boolean; instant?: boolean }) {
  return (
    <Frame overlay bare={bare} instant={instant} letter="A">
      {(theme) => <Film theme={theme} />}
    </Frame>
  );
}

function Film({ theme }: { theme: StudyTheme }) {
  const story = landingStory();
  const reduced = useReducedMotion();
  const webgl = useWebgl();
  const [shot, setShot] = useState(0);
  const [paused, setPaused] = useState(false);
  const [lost, setLost] = useState(false);
  /** The visitor has turned or zoomed: the camera is theirs until they hand it back. */
  const [held, setHeld] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const camera = useRef<FilmCamera>(null);
  const press = useRef<{ x: number; y: number } | null>(null);
  const fixed = shot === 2;
  const hub = landingHub();
  const view = fixed ? hub.after : hub.before;
  const flat = webgl === false || lost;
  const { facility } = hub;

  const running = !paused && !reduced;
  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setShot((n) => (n + 1) % SHOTS.length), SHOT_MS);
    return () => window.clearTimeout(timer);
  }, [shot, running]);

  const onKey = (e: KeyboardEvent) => {
    const turn: Record<string, [number, number, number]> = {
      ArrowLeft: [-0.16, 0, 1],
      ArrowRight: [0.16, 0, 1],
      ArrowUp: [0, -0.09, 1],
      ArrowDown: [0, 0.09, 1],
      "+": [0, 0, 0.85],
      "=": [0, 0, 0.85],
      "-": [0, 0, 1.18],
    };
    if (e.key === "0" || e.key === "Escape") return setHeld(false);
    const step = turn[e.key];
    if (!step || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    setHeld(true);
    camera.current?.orbitBy(...step);
  };

  const first = story.entries.find((e) => e.kind === "first")!;
  const repeat = story.entries.find((e) => e.kind === "repeat")!;

  return (
    <main ref={stageRef} className={styles.stage}>
      <div className={styles.copy}>
        <h1>
          <span>Find the mistake.</span> <span>Rewind it.</span>
        </h1>
        <p>Rewind is the undo button for warehouse stock records.</p>
        <Actions />
      </div>

      <div
        className={styles.view}
        role="group"
        aria-label={`${facility.name}, a model of the warehouse with the faulty aisle marked. Arrow keys turn it, plus and minus zoom, 0 returns to the film.`}
        tabIndex={flat ? -1 : 0}
        onKeyDown={onKey}
        onPointerDown={(e) => {
          press.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          // A click alone changes nothing; only a real drag or pinch takes the camera.
          // Left or middle button, or a finger: the right button does nothing to this camera.
          if (e.buttons & 5 && press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 4) setHeld(true);
        }}
        onWheel={() => setHeld(true)}
      >
        {flat ? (
          <div className={styles.flat}>
            <PlanView facility={facility} summaries={view.summaries} selected={story.zoneId} onSelect={() => {}} />
          </div>
        ) : webgl ? (
          <Film3D
            className={styles.canvas}
            theme={theme}
            shot={shot}
            held={held}
            paused={paused}
            reduced={reduced}
            containerRef={containerRef}
            stageRef={stageRef}
            cameraRef={camera}
            onLost={() => setLost(true)}
          />
        ) : null}
      </div>

      <div key={shot} className={styles.caption}>
        {shot === 0 ? (
          <ul>
            <li>
              <time>{first.time}</time>
              <b>−{story.repeated} beams</b>
            </li>
            <li data-wrong>
              <time>{repeat.time}</time>
              <b>−{story.repeated} beams again</b>
            </li>
          </ul>
        ) : (
          <dl data-fixed={fixed}>
            <div>
              <dt>Records say</dt>
              <dd>{fixed ? story.recordedRight : story.recordedWrong}</dd>
            </div>
            <div>
              <dt>On the shelf</dt>
              <dd>{story.shelf}</dd>
            </div>
          </dl>
        )}
      </div>

      <div className={styles.story}>
        {/* Announced only when the visitor is the one moving through the film. */}
        <p key={shot} aria-live={running ? "off" : "polite"}>
          {filmSentences()[shot]}
        </p>
        {flat ? null : held ? (
          <button type="button" className={styles.follow} onClick={() => setHeld(false)}>
            <Icon name="reset" size={14} />
            Follow the film
          </button>
        ) : (
          <span className={styles.hint}>Drag to look around</span>
        )}
      </div>

      <div className={styles.film}>
        <button type="button" className={styles.play} onClick={() => setPaused((p) => !p)} aria-label={paused || reduced ? "Play" : "Pause"} disabled={reduced}>
          <Icon name={paused || reduced ? "play" : "pause"} size={18} />
        </button>
        {SHOTS.map((label, i) => (
          <button
            key={label}
            type="button"
            className={styles.chapter}
            aria-current={shot === i}
            onClick={() => {
              // Choosing a shot is asking to see it, so the camera goes there.
              setHeld(false);
              setShot(i);
            }}
          >
            <span className={styles.track}>{shot === i ? <i key={`${shot}-${running}`} data-running={running} style={{ animationDuration: `${SHOT_MS}ms` }} /> : null}</span>
            {label}
          </button>
        ))}
      </div>
    </main>
  );
}
