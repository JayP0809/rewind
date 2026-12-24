// Formatting pinned to en-US and UTC so server and client render identical text.

const units = new Intl.NumberFormat("en-US");
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const time = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export const fmtUnits = (n: number) => units.format(n);
export const fmtSigned = (n: number) => (n > 0 ? `+${units.format(n)}` : units.format(n).replace("-", "−"));
export const fmtMoney = (n: number) => money.format(n).replace("-", "−");
export const fmtTime = (iso: string) => `${time.format(new Date(iso))} UTC`;
export const fmtDate = (iso: string) => date.format(new Date(iso));
/** The wall clock at a site, with the zone's short name (for example "08:04 CST"). */
export const fmtLocalTime = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone, timeZoneName: "short" }).format(new Date(iso));
export const fmtPct = (value: number, total: number) =>
  total === 0 ? "n/a" : `${Math.round((value / total) * 100)}%`;
/** Second-precision clock time, for postings that can be seconds apart (duplicates). */
export const fmtClock = (iso: string) => iso.slice(11, 19);
export const fmtStamp = (iso: string) => `${date.format(new Date(iso))}, ${iso.slice(11, 19)} UTC`;
