"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";
import styles from "./Popover.module.css";

/**
 * One button that holds secondary controls until they are asked for.
 * Closes on Escape (focus returns to the button) and on a press outside.
 * The panel is not a menu: it holds ordinary buttons and fields.
 */
export function Popover({
  label,
  icon,
  children,
  align = "end",
  side = "bottom",
  count = 0,
  iconOnly = false,
  className,
}: {
  label: string;
  icon?: IconName;
  children: ReactNode;
  align?: "start" | "end";
  side?: "top" | "bottom";
  /** How many settings inside differ from the default. */
  count?: number;
  iconOnly?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  // Keeps the panel on screen: a button near an edge would otherwise push it off a narrow window.
  const fit = useCallback((panel: HTMLDivElement | null) => {
    if (!panel) return;
    panel.style.translate = "";
    const box = panel.getBoundingClientRect();
    const room = document.documentElement.clientWidth - 8;
    const shift = box.left < 8 ? 8 - box.left : box.right > room ? room - box.right : 0;
    if (shift) panel.style.translate = `${shift}px 0`;
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // The page's own Escape handling (clear the selection) waits for the next press.
      e.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className={styles.wrap} ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`${styles.button} ${className ?? ""}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={iconOnly ? label : undefined}
        data-icon-only={iconOnly || undefined}
        onClick={() => setOpen((v) => !v)}
      >
        {icon ? <Icon name={icon} size={16} /> : null}
        {iconOnly ? null : (
          <>
            <span>
              {label}
              {count ? ` (${count})` : ""}
            </span>
            <Icon name={open === (side === "bottom") ? "chevronUp" : "chevronDown"} size={14} />
          </>
        )}
      </button>
      {open ? (
        <div ref={fit} id={id} className={styles.panel} data-align={align} data-side={side} role="group" aria-label={label}>
          {children}
        </div>
      ) : null}
    </div>
  );
}
