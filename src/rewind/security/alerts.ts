// The one shape of a security alert, whether it came from the server or from the fictional demo,
// and the text files made from a list of them.

import type { Severity } from "./rules.ts";

export type Resolution = "expected" | "handled" | "false_alarm" | "corrected";
/** What a person can conclude. `corrected` is set only when the records show a correction. */
export type ChosenResolution = Exclude<Resolution, "corrected">;

export interface SecurityAlert {
  id: string;
  rule: string;
  severity: Severity;
  status: "open" | "resolved";
  resolution: Resolution | null;
  firstActivityAt: string;
  lastActivityAt: string;
  detectedAt: string;
  resolvedAt: string | null;
  occurrences: number;
  evidence: Record<string, unknown>;
}

const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** Most urgent first, then the most recent. The same order the server uses. */
export function byUrgency(a: SecurityAlert, b: SecurityAlert): number {
  return RANK[a.severity] - RANK[b.severity] || b.lastActivityAt.localeCompare(a.lastActivityAt) || a.id.localeCompare(b.id);
}

export type ExportKind = "alerts" | "audit" | "events";
export type ExportFormat = "csv" | "json";

/**
 * One CSV field. Text starting like a spreadsheet formula is prefixed so it stays text; numbers
 * are left as numbers.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  let text = typeof value === "string" ? value : JSON.stringify(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function toCsv(rows: readonly Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const columns = Object.keys(rows[0]!);
  return [columns.join(","), ...rows.map((row) => columns.map((c) => csvCell(row[c])).join(","))].join("\r\n") + "\r\n";
}

export interface ExportFile {
  filename: string;
  contentType: string;
  content: string;
}

export function exportFile(name: string, format: ExportFormat, rows: readonly Record<string, unknown>[]): ExportFile {
  return {
    filename: `${name}.${format}`,
    contentType: format === "csv" ? "text/csv;charset=utf-8" : "application/json",
    content: format === "csv" ? toCsv(rows) : JSON.stringify(rows, null, 2),
  };
}
