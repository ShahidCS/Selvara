/* The demonstration's seeded incidents (data/seed.json) hold their times as hours from now, so a deadline that runs still runs whenever the page is
   opened: -30 is thirty hours ago, 18 is in eighteen hours. This turns them into moments, once, when the data loads (lib/data.ts). Pure. */
const TIMES = new Set(["reportedAt", "noticedAt", "awareAt", "closedAt", "nextDueAt", "at", "occurredAt", "createdAt", "dueAt", "sentAt", "waivedAt", "confirmedAt", "half", "threeQuarters", "overdue", "daily", "triage"]);
export function seedTimes<T>(v: T, now: number): T {
  if (Array.isArray(v)) return v.map((x) => seedTimes(x, now)) as T;
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === "number" && TIMES.has(k) ? now + Math.round(x * 3600_000) : seedTimes(x, now)])) as T;
}
