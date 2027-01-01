/* How the record page shows what the server answered: the order of the notices and the chip of the breach decision. Pure. */
import type { IncidentView, NoticeView } from "@/lib/incidentApi";

type Listed = Pick<NoticeView, "status" | "dueAt">;
const settled = (n: Listed) => n.status === "Sent" || n.status === "Not needed";
/** The notices in the order of their deadlines: what is still open first, the nearest one on top, then the open ones without a fixed time, then the settled
 *  ones as they were added. */
export const byDeadline = <T extends Listed>(notices: readonly T[]): T[] => { const at = (n: T) => (settled(n) ? 0 : n.dueAt ?? Infinity);
  return [...notices.filter((n) => !settled(n)).sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b))), ...notices.filter(settled)]; };

export interface ChipText { text: string; cls: "ok" | "warn" | "neutral"; icon: string }
/** The chip of the breach decision. Before triage nobody knows yet whether one is needed, and an old closed record never said. */
export function breachChip(x: Pick<IncidentView, "status" | "personalData" | "personalDataText"> & { breach: Pick<IncidentView["breach"], "missing" | "current"> }, waits: boolean): ChipText {
  if (waits) return { text: "Waiting for confirmation", cls: "warn", icon: "gauge" };
  if (x.breach.missing) return { text: "Needed", cls: "warn", icon: "gauge" };
  if (x.breach.current) return { text: "Decided", cls: "ok", icon: "check" };
  if (x.status === "Reported" && x.personalData !== "no") return { text: "After triage", cls: "neutral", icon: "clock" };
  return x.personalDataText === "Not recorded" ? { text: "Not recorded", cls: "neutral", icon: "dot" } : { text: "Not needed", cls: "neutral", icon: "dot" };
}
