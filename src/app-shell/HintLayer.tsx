"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { hintFor } from "@/rewind/plain/hints";
import styles from "./HintLayer.module.css";

const CONTROL = "[data-hint],button,a[href],[role=tab],[role=button],[role=switch],summary,select,input,label";

interface Tip {
  text: string;
  shortcut?: string;
  x: number;
  y: number;
  below: boolean;
}

/** The text to preview for a control: its own data-hint, a title it carried before, or the plain dictionary. */
function previewFor(el: HTMLElement): { text: string; shortcut?: string } | null {
  if (el.closest("[data-nohint]")) return null;
  let text = el.dataset.hint ?? null;
  if (!text && el.title) {
    // Take over a slow native tooltip so only one preview ever shows.
    el.dataset.hint = el.title;
    el.removeAttribute("title");
    text = el.dataset.hint;
  }
  if (!text) {
    const name = el.getAttribute("aria-label") || (el.textContent ?? "").slice(0, 80);
    text = hintFor(name);
  }
  return text ? { text, shortcut: el.dataset.shortcut } : null;
}

/**
 * Hover previews for the whole app: a short, plain sentence that says what a control will do
 * before it is used. Mouse hover after a short pause, keyboard focus at once; never on touch; Escape, a press
 * or a scroll closes it. On touch, press and hold shows it. One delegated listener, so every control in the shell gets it without per-control code.
 */
export function HintLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const id = useId();
  const current = useRef<HTMLElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const shown = useRef(false);

  useEffect(() => {
    const hide = () => {
      window.clearTimeout(timer.current);
      if (current.current) current.current.removeAttribute("aria-describedby");
      current.current = null;
      shown.current = false;
      setTip(null);
    };
    const show = (el: HTMLElement) => {
      const p = previewFor(el);
      if (!p) return;
      const r = el.getBoundingClientRect();
      const below = r.bottom + 70 < window.innerHeight;
      current.current = el;
      shown.current = true;
      el.setAttribute("aria-describedby", id);
      setTip({ text: p.text, shortcut: p.shortcut, x: Math.max(12, Math.min(r.left + r.width / 2, window.innerWidth - 12)), y: below ? r.bottom + 8 : r.top - 8, below });
    };
    const find = (t: EventTarget | null) => (t instanceof Element ? (t.closest(CONTROL) as HTMLElement | null) : null);

    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = find(e.target);
      if (!el || el === current.current) return;
      hide();
      if (!previewFor(el)) return;
      // A tip that was just showing is replaced at once, so moving along a row of buttons feels continuous.
      timer.current = window.setTimeout(() => show(el), shown.current ? 80 : 420);
    };
    const out = (e: PointerEvent) => {
      const el = find(e.target);
      if (el && !el.contains(e.relatedTarget as Node | null)) hide();
    };
    const focus = (e: FocusEvent) => {
      const el = find(e.target);
      if (el?.matches(":focus-visible")) {
        hide();
        show(el);
      }
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && hide();

    // Touch has no hover: press and hold a control for half a second to see what it does. The press that
    // opened the preview does not also activate the control.
    let hold: number | undefined;
    let suppress = false;
    const down = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return hide();
      const el = find(e.target);
      window.clearTimeout(hold);
      if (!el || !previewFor(el)) return;
      hold = window.setTimeout(() => {
        suppress = true;
        show(el);
        timer.current = window.setTimeout(hide, 2800);
      }, 550);
    };
    const release = () => window.clearTimeout(hold);
    const click = (e: MouseEvent) => {
      if (!suppress) return;
      suppress = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const menu = (e: Event) => {
      if (suppress) e.preventDefault();
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", release, true);
    document.addEventListener("pointercancel", release, true);
    document.addEventListener("click", click, true);
    document.addEventListener("contextmenu", menu);
    window.addEventListener("scroll", hide, true);
    return () => {
      hide();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", release, true);
      document.removeEventListener("pointercancel", release, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("contextmenu", menu);
      window.clearTimeout(hold);
      window.removeEventListener("scroll", hide, true);
    };
  }, [id]);

  const box = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState<number | null>(null);
  // Centre on the control, then slide into view so a control at the edge never squeezes the text narrow.
  useLayoutEffect(() => {
    if (!tip || !box.current) return setLeft(null);
    const w = box.current.offsetWidth;
    setLeft(Math.max(8, Math.min(tip.x - w / 2, window.innerWidth - w - 8)));
  }, [tip]);

  if (!tip) return null;
  return (
    <div ref={box} id={id} role="tooltip" className={styles.tip} data-below={tip.below} style={{ left: left ?? 0, top: tip.y, visibility: left === null ? "hidden" : "visible" }}>
      {tip.text}
      {tip.shortcut ? <kbd>{tip.shortcut}</kbd> : null}
    </div>
  );
}
