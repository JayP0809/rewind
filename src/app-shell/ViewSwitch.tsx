"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import styles from "./ViewSwitch.module.css";

export interface View {
  href: string;
  label: string;
}

/** The pages that sit under one entry in the header, side by side. */
export function ViewSwitch({ views, label }: { views: readonly View[]; label: string }) {
  const pathname = usePathname();
  // A simulation stays a simulation when moving between its views.
  const sim = useSearchParams().get("sim");
  return (
    <nav className={styles.views} aria-label={label}>
      {views.map((v) => (
        <Link key={v.href} href={sim ? `${v.href}?sim=${encodeURIComponent(sim)}` : v.href} aria-current={pathname.startsWith(v.href) ? "page" : undefined}>
          {v.label}
        </Link>
      ))}
    </nav>
  );
}
