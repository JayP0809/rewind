import type { HeatMetric, ZoneHeat } from "@/rewind/model/engine";

// Classed sequential ramps (five steps). Each metric has its own hue so the
// legend never needs to explain which overlay is on:
// inventory = cobalt, activity = neutral ink, incidents = signal.
const RAMPS: Record<HeatMetric, Record<"light" | "dark", string[]>> = {
  inventory: {
    light: ["#dfe4fc", "#b7c2fa", "#8798f6", "#5468f2", "#2440f0"],
    dark: ["#1d2343", "#28346e", "#3349a3", "#4d66db", "#8297ff"],
  },
  activity: {
    light: ["#e1e4e8", "#c3c8cf", "#9aa1ab", "#646c77", "#2c323a"],
    dark: ["#252b34", "#3b434e", "#5b6470", "#8a939f", "#c9ced5"],
  },
  incidents: {
    light: ["#fde6de", "#fbc2ae", "#f8977a", "#f4714d", "#e0441c"],
    dark: ["#3a1d15", "#5f2918", "#8f3a1f", "#c84c26", "#ff7b52"],
  },
};

export const NOT_APPLICABLE = { light: "#cfd4db", dark: "#2c323b" } as const;

export function heatClass(intensity: number): number {
  return Math.min(4, Math.floor(intensity * 5));
}

export function heatColors(
  heat: ZoneHeat[],
  metric: HeatMetric,
  theme: "light" | "dark",
): Record<string, string | null> {
  return Object.fromEntries(
    heat.map((h) => [
      h.zoneId,
      h.value === null ? NOT_APPLICABLE[theme] : h.value === 0 ? null : RAMPS[metric][theme][heatClass(h.intensity)]!,
    ]),
  );
}

export function rampFor(metric: HeatMetric, theme: "light" | "dark"): string[] {
  return RAMPS[metric][theme];
}

/** Readable text color for a solid background (WCAG relative luminance). */
export function textOn(hex: string): string {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? "#101318" : "#ffffff";
}
