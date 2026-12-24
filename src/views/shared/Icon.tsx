// One authored icon set: 20px grid, 1.6 stroke, round joins.
const PATHS = {
  sun: "M10 6.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM10 2v1.6M10 16.4V18M2 10h1.6M16.4 10H18M4.3 4.3l1.2 1.2M14.5 14.5l1.2 1.2M4.3 15.7l1.2-1.2M14.5 5.5l1.2-1.2",
  moon: "M16 12.4A6.5 6.5 0 0 1 7.6 4a6.5 6.5 0 1 0 8.4 8.4Z",
  walls: "M3 16V8l7-4 7 4v8M3 16h14M7 16v-5h6v5",
  tag: "M3 3h6.5l7.5 7.5-6.5 6.5L3 9.5V3ZM6.5 6.5h.01",
  ruler: "M2.5 13.5 13.5 2.5l4 4-11 11-4-4ZM6 10l1.5 1.5M8.5 7.5 10 9M11 5l1.5 1.5",
  play: "M6 4.5v11l9-5.5-9-5.5Z",
  pause: "M7 4.5v11M13 4.5v11",
  prev: "M12.5 4.5 7 10l5.5 5.5",
  next: "M7.5 4.5 13 10l-5.5 5.5",
  close: "M5 5l10 10M15 5 5 15",
  check: "M4 10.5 8 14.5 16 5.5",
  alert: "M10 3 18 16.5H2L10 3ZM10 8v3.5M10 14h.01",
  grid: "M3 3h6v6H3V3ZM11 3h6v6h-6V3ZM3 11h6v6H3v-6ZM11 11h6v6h-6v-6Z",
  orbit: "M10 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2.5 10c0-2 3.4-3.6 7.5-3.6s7.5 1.6 7.5 3.6-3.4 3.6-7.5 3.6S2.5 12 2.5 10Z",
  plan: "M3 3h14v14H3V3ZM3 9h7v8M10 3v6h7",
  tour: "M4 16c2-5 3-9 6-9s4 4 6 9M10 7V3",
  reset: "M4 10a6 6 0 1 0 1.8-4.3M4 3.5v3.2h3.2",
  arrowRight: "M4 10h12M11 5l5 5-5 5",
  people: "M7 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM2.5 16c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5M13.5 9a2 2 0 1 0 0-4M14.5 11.6c1.7.4 3 2 3 4.4",
  chevronDown: "M5 8l5 5 5-5",
  chevronUp: "M5 12l5-5 5 5",
  eye: "M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10ZM10 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z",
  search: "M9 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12ZM17 17l-3.8-3.8",
  ledger: "M7.5 5H17M7.5 10H17M7.5 15H17M3.5 5h.01M3.5 10h.01M3.5 15h.01",
  history: "M3.5 10a6.5 6.5 0 1 0 1.9-4.6M3.5 3.8v2.6h2.6M10 6.5V10l2.5 1.6",
  first: "M5 4.5v11M15 4.5 9.5 10l5.5 5.5",
  last: "M15 4.5v11M5 4.5l5.5 5.5L5 15.5",
  more: "M5 10h.01M10 10h.01M15 10h.01",
  shield: "M10 2.5 16.5 5v5c0 4-2.8 6.6-6.5 7.5C6.3 16.6 3.5 14 3.5 10V5L10 2.5ZM7 10l2 2 4-4",
  truck: "M2 5h10v8H2V5ZM12 8h3.5L18 11v2h-6V8ZM5.5 15.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM14.5 15.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
