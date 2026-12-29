/* My Work (/ws/work: greeting, Tasks and Policies tabs) state. Demo only: per-user acknowledgements, remarks and concerns live in memory (never
 * localStorage: no record data in client storage). A real API owns them (see docs/guides/checklist/me.md "Security notes"); production copies
 * the signed-in person's own records in here (services/ws.ts). */
import seed from "@/data/meSeed.json";
import { DATA } from "@/lib/data";
import { roleOf } from "@/lib/rbac";
import { randInt } from "@/lib/security";
import type { PolicyFeedback } from "@/lib/policyReading";
import { isPolicyInForce, policyBaseStatus } from "@/lib/policyStatus";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Ack { at: string; ver: string; /** WS6: the content hash acknowledged (none: seeded, or recorded before WS6) */ hash?: string }
/** A task in My tasks. Every task opens a real page (A6): a Review opens the policy, an Acknowledge opens the policy text. A Review is open while
 *  the policy waits for review and drops off when it moves on; an Acknowledge is done when the acknowledgement is recorded. Nothing completes on a click. */
export type MeTask = { id: string; kind: "Review" | "Acknowledge"; title: string; policyId?: string; detail: string; due: string; late: boolean; ack?: string; btn: string };

/** user (persona name) -> policyId -> acknowledgement. Per-user, so one person's acknowledgement never counts for another. */
const PRODUCTION = (process.env.NEXT_PUBLIC_API_MODE || "mock") === "http";
const ACKS: Record<string, Record<string, Ack>> = PRODUCTION ? {} : JSON.parse(JSON.stringify(seed.acks));
/** WS6 (demonstration): every acknowledgement recorded in this tab, one per version, never overwritten (the server keeps them as records). */
const ACK_LOG: ({ user: string; policyId: string } & Ack)[] = [];
/** Production: the signed-in person's acknowledgements, from the server (services/ws.ts). */
export function setAcks(user: string, acks: Record<string, Ack>) { for (const k of Object.keys(ACKS)) delete ACKS[k]; ACKS[user] = { ...acks }; }
/** WS6: remarks and concerns. Production: the signed-in person's own, from the server. Demonstration: every persona's, in this tab only. */
const FEEDBACK: PolicyFeedback[] = PRODUCTION ? [] : JSON.parse(JSON.stringify(seed.feedback));
export function setFeedback(list: PolicyFeedback[]) { FEEDBACK.splice(0, FEEDBACK.length, ...(Array.isArray(list) ? list : [])); }
/** The remarks and concerns held here (services/policyReading.ts filters and changes them). */
export const feedbackStore = (): PolicyFeedback[] => FEEDBACK;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fmtDay = (d = new Date()) => `${String(d.getDate()).padStart(2, "0")} ${MON[d.getMonth()]} ${d.getFullYear()}`;

/** Published = a version in force: status Approved ("Active" before the spec boards' names, read as Approved; lib/policyStatus.ts). Read-only
 *  view of the policy register. */
export const publishedPolicies = () => DATA.policies.filter((p: any) => isPolicyInForce(p));
/** The published text of a policy: its published version's body, else the register's copy (what production sends a member without the Policies module). */
export const publishedText = (id: string): string => {
  const p: any = DATA.policies.find((x: any) => x.id === id);
  const live = (p?.versions || []).find((v: any) => v.status === "Published");
  return String(live?.body || p?.body || "").trim();
};
export const approvedOn = (id: string): string => {
  if (PRODUCTION) { const p: any = DATA.policies.find((x: any) => x.id === id); const live = p?.versions?.find((v: any) => v.status === "Published"); return live?.approvedAt || live?.publishedAt || p?.approvedAt || "Not recorded"; }
  return (seed.approved as Record<string, string>)[id] || "Not recorded";
};
/** An acknowledgement only counts for the version and the text that were acknowledged; a new approved version needs a fresh acknowledgement. */
export function ackOf(user: string, policyId: string): Ack | null {
  const a = ACKS[user]?.[policyId];
  const p = DATA.policies.find((x: any) => x.id === policyId);
  const live = (p?.versions || []).find((v: any) => v.status === "Published");
  return a && p && a.ver === p.ver && !(a.hash && live?.publishedHash && a.hash !== live.publishedHash) ? a : null;
}
/** Records an acknowledgement of the live version (the service checks first that it was read: services/me.ts). A new version's record is
 *  added beside the earlier ones (ACK_LOG); the earlier ones are never changed. */
export function recordAck(user: string, policyId: string, hash?: string): Ack | null {
  const p = publishedPolicies().find((x: any) => x.id === policyId); // only published policies can be acknowledged
  if (!p) return null;
  const prev = ackOf(user, policyId); if (prev) return prev; // once per version
  const a: Ack = { at: new Date().toISOString(), ver: String(p.ver), ...(hash ? { hash } : {}) };
  (ACKS[user] ||= {})[policyId] = a; ACK_LOG.push({ user, policyId, ...a });
  return a;
}
/** WS6: every acknowledgement of a policy by a person in this tab, oldest first (each version's record is kept). */
export const ackHistory = (user: string, policyId: string) => ACK_LOG.filter((x) => x.user === user && x.policyId === policyId);
export const toAcknowledge = (user: string) => publishedPolicies().filter((p: any) => !ackOf(user, p.id)).length;

export function tasksFor(roleId: string, user: string = roleOf(roleId).person): MeTask[] {
  if (PRODUCTION) return []; // WS9: production lists the person's tasks from GET ws/data/actionable (lib/approvalsWaiting.ts actionableFor)
  const all = seed.tasks as Record<string, MeTask[]>;
  /* a review task is open while its policy waits for review (as production lists them); once the policy is approved or returned it drops off */
  const seeded = (all[roleId] || []).filter((t) => t.kind !== "Review" || DATA.policies.some((x: any) => x.id === t.policyId && ["In review", "Awaiting approval"].includes(policyBaseStatus(x)))).map((t) => {
    const p = t.policyId ? DATA.policies.find((x: any) => x.id === t.policyId) : null;
    return p && t.kind !== "Review" ? { ...t, title: p.name } : t; // seeded titles are kept; ack titles follow the register name
  });
  // the published policies this person still has to acknowledge are tasks too, as in production's list (UI review v0.4 B1, finding B2-15)
  const covered = new Set(seeded.map((t) => t.ack).filter(Boolean));
  const acks: MeTask[] = publishedPolicies().filter((p: any) => !covered.has(p.id) && !ackOf(user, p.id)).map((p: any) => ({
    id: `ack-${p.id}`, kind: "Acknowledge", title: p.name, policyId: p.id, detail: "Read the published policy and acknowledge it.", due: "", late: false, ack: p.id, btn: "Acknowledge",
  }));
  return [...seeded, ...acks];
}
/** The greeting's summary of the "My tasks" list: the open tasks, and how many of them are policies to acknowledge. */
export function taskSummary(open: number, acks: number): string {
  const pol = (n: number) => `${n} ${n === 1 ? "policy" : "policies"} to acknowledge`;
  if (!open) return "You have no open tasks";
  if (acks >= open) return `You have ${pol(open)}`;
  const t = `${open} open ${open === 1 ? "task" : "tasks"}`;
  return acks ? `You have ${t}, including ${pol(acks)}` : `You have ${t}`;
}

export const SECURITY = seed.security;
export const SESSIONS = seed.sessions;

/** Recovery codes: 10 x XXXX-XXXX from a 32-character unambiguous alphabet, crypto.getRandomValues only. SYNTHETIC in this demo:
 *  never stored, logged or sent anywhere; the caller shows them once. A real API generates, hashes (Argon2id/bcrypt) and stores them server-side. */
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function generateRecoveryCodes(n = 10): string[] {
  const seg = () => Array.from({ length: 4 }, () => ALPHA[randInt(ALPHA.length)]).join("");
  return Array.from({ length: n }, () => `${seg()}-${seg()}`);
}
