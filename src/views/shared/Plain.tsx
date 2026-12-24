"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { TERMS, productNameOf, type TermKey } from "@/rewind/plain/labels";
import styles from "./Plain.module.css";

/**
 * A term with a plain-language explanation on hover, keyboard focus or tap.
 * Shows the everyday label by default (or the children you pass); the
 * technical name is named in the explanation, never lost. Escape closes it.
 */
export function Term({ term, children, technical }: { term: TermKey; children?: ReactNode; technical?: boolean }) {
  const t = TERMS[term];
  const id = useId();
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 288)), top: Math.min(r.bottom + 6, window.innerHeight - 140) });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <span
      ref={ref}
      className={styles.term}
      tabIndex={0}
      role="button"
      aria-describedby={open ? id : undefined}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onClick={() => setOpen((v) => !v)}
    >
      {children ?? (technical ? t.technical : t.label)}
      {open && pos ? (
        <span id={id} role="tooltip" className={styles.tip} style={{ left: pos.left, top: pos.top }}>
          <b>{t.label}</b>
          {t.plain}
          {t.technical.toLowerCase() !== t.label.toLowerCase() ? <i>Technical name: {t.technical}</i> : null}
        </span>
      ) : null}
    </span>
  );
}

/** Secondary technical information, closed by default. */
export function TechDetails({ summary = "Technical details", children, inherit }: { summary?: string; children: ReactNode; inherit?: boolean }) {
  return (
    <details className={`${styles.tech} ${inherit ? styles.inherit : ""}`}>
      <summary>{summary}</summary>
      <div>{children}</div>
    </details>
  );
}

/**
 * A product shown by its everyday name first, with the product id (SKU) kept
 * alongside in a quieter style. The id stays visible, selectable and copyable
 * for anyone who needs to quote or search it.
 */
export function ProductLabel({ sku }: { sku: string }) {
  return (
    <span className={styles.product}>
      <span className={styles.productName}>{productNameOf(sku)}</span>
      <span className={styles.productId} title="Product ID (SKU)">
        {sku}
      </span>
    </span>
  );
}
