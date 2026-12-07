/* WS6: reading a policy before acknowledging it, and remarks and concerns on it (owner brief; SOD_MATRIX section 5). Shared by My Work and
 * the Policies module (and the kit's policy viewer). Production: the server serves the version and records that it did (POST
 * ws/me/policies/:id/view), and refuses an acknowledgement, a remark or a concern on a version it did not serve to the person. The
 * demonstration applies the same rules to in-memory records of this tab (deny by default, SodError, an audit entry): a served-version record per
 * person, version and content hash; the acknowledgement and the feedback name the hash read. The viewer's scroll gate is only the experience. */
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { notifyDemo } from "@/lib/demoNotices";
import { ROLES, modAllowed } from "@/lib/rbac";
import { appStore } from "@/lib/store";
import { getActor, isSamePerson, SodError } from "@/lib/sod";
import { ackOf, approvedOn, feedbackStore } from "@/lib/me";
import { isPolicyInForce } from "@/lib/policyStatus";
import {
  CONCERN_MIN, HASH_RE, NOT_READ, REMARK_MIN, STALE_READ, ackStatusOf, noteBlock, policyContentText,
  type AckStatus, type FeedbackType, type PolicyFeedback, type PolicyReading,
} from "@/lib/policyReading";
import { sha256 } from "@/lib/accountSecurity";
import { apiFetch, apiLive } from "./http";
import { wsPost } from "./ws";

/* eslint-disable @typescript-eslint/no-explicit-any */
const enc = encodeURIComponent;
/** A version as far as reading goes: its label and its content. */
export interface VersionText { ver: string; name: string; body: string }

/** SHA-256 of a version's content, as the server computes it (lib/policyReading.ts policyContentText). */
export const contentHashOf = (v: { name: string; body: string }): Promise<string> => sha256(policyContentText(v.name, v.body));

/* ---------- the demonstration's served-version records (this tab only, never stored in the browser) ---------- */
const VIEWS = new Map<string, string>();
const viewKey = (policyId: string, ver: string, hash: string, who: string) => `${policyId}:${ver}:${hash}:${who.toLowerCase()}`;
/** Demonstration: records once that this version was served to the acting person; returns its hash and the time it was first served. */
export async function serveDemo(policyId: string, v: VersionText): Promise<{ hash: string; at: string }> {
  const hash = await contentHashOf(v); const me = getActor().name; const k = viewKey(policyId, v.ver, hash, me);
  let at = VIEWS.get(k);
  if (!at) { at = new Date().toISOString(); VIEWS.set(k, at); wsLog("policy.viewed", `${policyId} v${v.ver} served to ${me} for reading`, "Policy"); }
  return { hash, at };
}
/** Demonstration: an approval renumbers 0.x as 1.0; the approver read that content under the old label. */
export function carryDemoView(policyId: string, fromVer: string, toVer: string, hash: string): void {
  const me = getActor().name; const at = VIEWS.get(viewKey(policyId, fromVer, hash, me));
  if (at && !VIEWS.has(viewKey(policyId, toVer, hash, me))) VIEWS.set(viewKey(policyId, toVer, hash, me), at);
}
/** Demonstration, as the server's assertRead (deny by default): the hash sent must be the version's current one, and that version must have
 *  been served to the acting person. Throws SodError; returns the hash. */
export function assertReadDemo(policyId: string, ver: string, current: string, sent: unknown): string {
  const s = typeof sent === "string" ? sent.trim().toLowerCase() : "";
  if (!HASH_RE.test(s)) throw new SodError(NOT_READ);
  if (s !== current) throw new SodError(STALE_READ);
  if (!VIEWS.has(viewKey(policyId, ver, current, getActor().name))) throw new SodError(NOT_READ);
  return current;
}

/** The live (published) version as a reader gets it: the published version, else the register's copy (a member without Policies). */
export function liveText(p: any): (VersionText & Record<string, any>) | null {
  if (!p || !isPolicyInForce(p)) return null; // in force: Approved ("Active" before, read as Approved)
  const l = (p.versions || []).find((v: any) => v.status === "Published");
  return l ? l : { ver: String(p.ver), name: String(p.name ?? ""), body: String(p.body ?? "") };
}
const policyOf = (id: string): any => DATA.policies.find((x: any) => x.id === id);
/** A persona's full name for a register name ("J. Avery" is Jordan Avery), for the demonstration's notices. */
const personaOf = (name: string) => ROLES.find((r) => isSamePerson(r.person, name))?.person ?? name;
const mayRead = () => modAllowed(appStore.get().role, "ws", "me") || modAllowed(appStore.get().role, "ws", "policies");

/** The person's own remarks and concerns, newest first (production: the server sends only theirs). */
export function myFeedback(): PolicyFeedback[] {
  const all = feedbackStore(); const me = getActor().name;
  return (apiLive() ? all : all.filter((f) => isSamePerson(f.by, me))).slice().sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
/** The remarks and concerns on a policy, for its owner only (production: the server sends them to the owner only). */
export function feedbackOnPolicy(p: any): PolicyFeedback[] {
  if (apiLive()) return Array.isArray(p?.feedback) ? p.feedback : [];
  if (!p || !isSamePerson(p.owner, getActor().name)) return [];
  return feedbackStore().filter((f) => f.policyId === p.id).map((f) => ({ ...f, canRespond: true })).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
/** Where the person stands with the live version of a policy (an acknowledgement wins; a concern on that version without one is "Concern raised"). */
export function ackStatusFor(user: string, policyId: string): AckStatus {
  const l = liveText(policyOf(policyId)); if (!l) return "Not acknowledged";
  const concern = myFeedback().some((f) => f.type === "concern" && f.policyId === policyId && f.ver === l.ver);
  return ackStatusOf(!!ackOf(user, policyId), concern);
}

/** Opens the live version for reading: the server (or the demonstration) records that it served it to the person and sends its content hash. */
export async function readPolicy(policyId: string): Promise<PolicyReading> {
  if (apiLive()) return apiFetch<PolicyReading>(`/ws/me/policies/${enc(policyId)}/view`, { method: "POST", body: JSON.stringify({}) });
  if (!mayRead()) throw new SodError("Not permitted.");
  const p = policyOf(policyId); const l = liveText(p); if (!l) throw new SodError("Only a published policy can be read here.");
  const { hash, at } = await serveDemo(p.id, l); const me = getActor().name;
  const a = ackOf(me, p.id); const mine = myFeedback().filter((f) => f.policyId === p.id);
  const concern = mine.some((f) => f.type === "concern" && f.ver === l.ver && (!f.hash || f.hash === hash));
  return {
    mode: "read", id: p.id, name: l.name, ver: l.ver, hash, body: l.body, owner: p.owner, status: "Published",
    approvedBy: l.approvedBy, approvedOnBehalfOf: l.approvedOnBehalfOf, approvedAt: l.approvedAt || approvedOn(p.id), publishedAt: l.publishedAt, effective: l.effective, emergency: l.emergency,
    ack: a ? { at: a.at } : null, ackStatus: ackStatusOf(!!a, concern), feedback: mine, viewedAt: at,
  };
}

let seq = 0;
const nextId = () => { const n = Math.max(0, ...feedbackStore().map((f) => Number(/^PF-(\d+)$/.exec(f.id)?.[1] ?? 0))); seq = Math.max(seq, n) + 1; return `PF-${seq}`; };

/** A remark (visible to the policy's owner) or a concern (instead of acknowledging: the owner is told and the person's status is "Concern
 *  raised") on the version read. Refused without the version served to the person. */
export async function sendFeedback(r: Pick<PolicyReading, "id" | "hash">, type: FeedbackType, text: string): Promise<PolicyFeedback> {
  const bad = noteBlock(text, type === "concern" ? CONCERN_MIN : REMARK_MIN, type === "concern" ? "A concern" : "A remark"); if (bad) throw new SodError(bad);
  if (apiLive()) return wsPost<PolicyFeedback>(`/ws/me/policies/${enc(r.id)}/${type === "concern" ? "concerns" : "remarks"}`, { text: text.trim(), hash: r.hash });
  if (!modAllowed(appStore.get().role, "ws", "me")) throw new SodError("Not permitted.");
  const p = policyOf(r.id); const l = liveText(p); if (!l) throw new SodError("Only a published policy takes remarks and concerns.");
  const hash = assertReadDemo(p.id, l.ver, await contentHashOf(l), r.hash);
  const me = getActor().name;
  const f: PolicyFeedback = { id: nextId(), type, policyId: p.id, policyName: l.name, ver: l.ver, hash, by: me, at: new Date().toISOString(), text: text.trim(), status: "Open", thread: [] };
  feedbackStore().unshift(f);
  // the text is for the owner: the audit entry names the record, never what it says
  wsLog(type === "concern" ? "policy.concern.raised" : "policy.remark.added", `${p.id} v${l.ver} ${f.id} by ${me}`, "Policy");
  if (!isSamePerson(p.owner, me)) notifyDemo(personaOf(p.owner), type === "concern" ? `${me} raised a concern about policy ${p.id} ${l.name} v${l.ver}.` : `${me} added a remark on policy ${p.id} ${l.name} v${l.ver}.`, `/ws/policies/${p.id}`);
  return f;
}

/** The thread: the policy's owner responds (Answered, its writer told); the writer replies (Open again, the owner told). Anyone else: not found. */
export async function replyFeedback(id: string, text: string): Promise<PolicyFeedback> {
  const bad = noteBlock(text, REMARK_MIN, "A reply"); if (bad) throw new SodError(bad);
  if (apiLive()) return wsPost<PolicyFeedback>(`/ws/me/feedback/${enc(id)}`, { text: text.trim() });
  const f = feedbackStore().find((x) => x.id === id); const me = getActor().name;
  const p = f ? policyOf(f.policyId) : null; const owner = !!p && isSamePerson(p.owner, me);
  if (!f || (!owner && !isSamePerson(f.by, me))) throw new SodError("Remark not found.");
  const was = f.status; f.thread.push({ at: new Date().toISOString(), by: me, byOwner: owner, text: text.trim() }); f.status = owner ? "Answered" : "Open";
  wsLog(owner ? "policy.feedback.responded" : "policy.feedback.replied", `${f.policyId} v${f.ver} ${f.id} by ${me} (${was} → ${f.status})`, "Policy");
  if (owner && !isSamePerson(f.by, me)) notifyDemo(personaOf(f.by), `${me} responded to your ${f.type} on policy ${f.policyId} ${f.policyName} v${f.ver}.`, "/ws/work");
  if (!owner && p) notifyDemo(personaOf(p.owner), `${me} replied about policy ${f.policyId} ${f.policyName} v${f.ver}.`, `/ws/policies/${f.policyId}`);
  return { ...f, ...(owner ? { canRespond: true } : {}) };
}
