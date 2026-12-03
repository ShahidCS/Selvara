/* Server-only. WS6: reading before acknowledging or deciding a policy (owner brief; SOD_MATRIX section 5). The records (no migration: kinds of
   ws_records, read by id or with the reviewed fields of fields.ts, never with a list):
   - policy-view      `<policy>:<ver>:<hash>:<user>`: the server served this exact version (label and content hash) to this person, with its
                      time. Written when the viewer is opened (once; audited `policy.viewed`), never by the browser alone.
   - policy-ack       `<policy>:<ver>:<hash>:<user>`: an acknowledgement, one per person and version, never overwritten. A record from
                      before WS6 is `<policy>:<user>` without a hash: it still counts for its version (it was the rule then).
   - policy-feedback  `PF-n`: a remark or a concern on one version, with its thread (the writer and the policy's owner).
   - policy-draft     `<policy>:<ver>:<user>`: an approver's private draft remarks (Save and decide later), bound to the hash it was written on.
   Deny by default: an acknowledgement or a decision names the hash it was shown; it must be the version's current hash and the server must
   have served that version to the person (assertRead). The scroll gate in the browser is only the experience on top. */
import { HASH_RE, NOT_READ, STALE_READ, policyContentText } from "@/lib/policyReading";
import { sha256Hex } from "../crypto";
import { WsConflict, WsRefused, isoUtc, type Rec, type WsTx } from "./store";

export const VIEW_KIND = "policy-view"; export const ACK_KIND = "policy-ack"; export const FEEDBACK_KIND = "policy-feedback"; export const DRAFT_KIND = "policy-draft";
/** A version as far as reading goes: its label and its content. */
export interface VersionContent { ver: string; name: string; body: string }
export interface PolicyView { policyId: string; ver: string; hash: string; userId: string; name: string; at: string; /** recorded under this label before an approval renumbered it (0.x to 1.0) */ carriedFrom?: string }
export interface Ack { policyId: string; userId: string; name: string; ver: string; at: string; /** WS6: the content hash acknowledged (none: recorded before WS6) */ hash?: string; /** WS6: when the version was served to the person */ viewedAt?: string }
export interface StoredFeedback {
  id: string; type: "remark" | "concern"; policyId: string; policyName: string; ver: string; hash: string; userId: string; by: string; at: string; text: string;
  status: "Open" | "Answered"; thread: { at: string; byId: string; by: string; byOwner: boolean; text: string }[];
}
export interface DecisionDraft { policyId: string; ver: string; hash: string; userId: string; remarks: string; at: string }

/** SHA-256 of the version's content (name and body), hex. */
export const contentHash = (v: { name: string; body: string }) => sha256Hex(policyContentText(v.name, v.body));
const viewId = (policyId: string, ver: string, hash: string, userId: string) => `${policyId}:${ver}:${hash}:${userId}`;
export const ackId = viewId;
export const draftId = (policyId: string, ver: string, userId: string) => `${policyId}:${ver}:${userId}`;
const legacyAckId = (policyId: string, userId: string) => `${policyId}:${userId}`;
const policyRecord = (id: string) => ({ kind: "policy", id });

/** Records that the server served this exact version to the person (once, with the server's time; audited the first time). */
export async function recordView(t: WsTx, policyId: string, v: VersionContent, hash: string): Promise<string> {
  const id = viewId(policyId, v.ver, hash, t.actor.id);
  const prev = await t.get<PolicyView>(VIEW_KIND, id); if (prev) return prev.data.at;
  const x: PolicyView = { policyId, ver: v.ver, hash, userId: t.actor.id, name: t.actor.name, at: isoUtc(t.now) };
  try { await t.insert(VIEW_KIND, id, x); } catch (e) { if (e instanceof WsConflict) return x.at; throw e; } // opened twice at once: one record
  await t.audit("policy.viewed", `${policyId} v${v.ver} served to ${t.actor.name} for reading`, "Policy", false, { record: policyRecord(policyId), changes: { viewedVersion: { from: null, to: v.ver }, contentHash: { from: null, to: hash } } });
  return x.at;
}
/** An approval renumbers a 0.x version 1.0: the approver read that content under the old label, so the new label is recorded as read too. */
export async function carryView(t: WsTx, policyId: string, fromVer: string, toVer: string, hash: string): Promise<void> {
  const from = await t.get<PolicyView>(VIEW_KIND, viewId(policyId, fromVer, hash, t.actor.id)); if (!from) return;
  const id = viewId(policyId, toVer, hash, t.actor.id); if (await t.get(VIEW_KIND, id)) return;
  await t.insert(VIEW_KIND, id, { ...from.data, ver: toVer, carriedFrom: fromVer });
}
/** Deny by default: the request names the hash the person was shown; it must be the version's current hash, and the server must have served
 *  this version to this person. Returns the hash. 403 when it was not served (or no hash was sent), 409 when the content changed since. */
export async function assertRead(t: WsTx, policyId: string, v: VersionContent, sent: unknown): Promise<string> {
  const hash = await contentHash(v); const s = typeof sent === "string" ? sent.trim().toLowerCase() : "";
  if (!HASH_RE.test(s)) throw new WsRefused(NOT_READ, 403);
  if (s !== hash) throw new WsRefused(STALE_READ, 409);
  if (!(await t.get<PolicyView>(VIEW_KIND, viewId(policyId, v.ver, hash, t.actor.id)))) throw new WsRefused(NOT_READ, 403);
  return hash;
}
/** When the version was served to the person (null: never). */
export async function viewedAt(t: WsTx, policyId: string, v: VersionContent, hash: string): Promise<string | null> {
  return (await t.get<PolicyView>(VIEW_KIND, viewId(policyId, v.ver, hash, t.actor.id)))?.data.at ?? null;
}

/** Whether an acknowledgement counts for this version and content: the same hash, or (recorded before WS6) the same label. */
export const ackCounts = (a: Ack, ver: string, hash: string) => a.ver === ver && (a.hash ? a.hash === hash : true);
/** The person's acknowledgement of exactly this version, if any (read by id: the WS6 record, then a record from before WS6). */
export async function ackOf(t: WsTx, policyId: string, ver: string, hash: string, userId: string): Promise<Ack | null> {
  const a = await t.get<Ack>(ACK_KIND, ackId(policyId, ver, hash, userId)); if (a) return a.data;
  const old = await t.get<Ack>(ACK_KIND, legacyAckId(policyId, userId));
  return old && ackCounts(old.data, ver, hash) ? old.data : null;
}
/** Every acknowledgement the person recorded (all versions, every one: a scan by person). */
export async function acksOfUser(t: WsTx, userId: string): Promise<Ack[]> {
  const out: Ack[] = []; await t.scan<Ack>(ACK_KIND, { userId }, (b) => { for (const r of b) if (r.data.userId === userId) out.push(r.data); }); return out;
}
/** The people who acknowledged this version and content (every record of the version, read by policy and version). */
export async function ackersOf(t: WsTx, policyId: string, ver: string, hash: string): Promise<Set<string>> {
  const who = new Set<string>();
  await t.scan<Ack>(ACK_KIND, { policyId, ver }, (b) => { for (const r of b) if (r.data.policyId === policyId && ackCounts(r.data, ver, hash)) who.add(r.data.userId); });
  return who;
}
/** Records the acknowledgement of the served version: once per person and version (never overwritten), with the server's time; audited. */
export async function recordAck(t: WsTx, policyId: string, v: VersionContent, hash: string): Promise<{ at: string; ver: string; hash: string; already: boolean }> {
  const me = t.actor; const prev = await ackOf(t, policyId, v.ver, hash, me.id);
  if (prev) return { at: prev.at, ver: v.ver, hash, already: true };
  const seen = await viewedAt(t, policyId, v, hash);
  const a: Ack = { policyId, userId: me.id, name: me.name, ver: v.ver, hash, at: isoUtc(t.now), ...(seen ? { viewedAt: seen } : {}) };
  await t.insert(ACK_KIND, ackId(policyId, v.ver, hash, me.id), a);
  await t.audit("policy.acknowledged", `${policyId} v${v.ver} by ${me.name}`, "Policy", false, { record: policyRecord(policyId), changes: { acknowledgedVersion: { from: null, to: v.ver }, contentHash: { from: null, to: hash } } });
  return { at: a.at, ver: v.ver, hash, already: false };
}

/** Feedback as a person sees it: names only (never member ids); `canRespond` for the policy's owner. */
export function feedbackView(f: StoredFeedback, ownerId: string | null, meId: string) {
  return { id: f.id, type: f.type, policyId: f.policyId, policyName: f.policyName, ver: f.ver, hash: f.hash, by: f.by, at: f.at, text: f.text, status: f.status,
    thread: f.thread.map((m) => ({ at: m.at, by: m.by, byOwner: m.byOwner, text: m.text })), ...(ownerId === meId ? { canRespond: true } : {}) };
}
/** The person's own remarks and concerns (every policy and version), newest first. */
export async function feedbackOfUser(t: WsTx, userId: string): Promise<StoredFeedback[]> {
  const out: StoredFeedback[] = []; await t.scan<StoredFeedback>(FEEDBACK_KIND, { userId }, (b) => { for (const r of b) if (r.data.userId === userId) out.push(r.data); }, { order: "desc" }); return out;
}
/** The remarks and concerns on these policies (for their owners), newest first. */
export async function feedbackOfPolicies(t: WsTx, ids: string[]): Promise<StoredFeedback[]> {
  const out: StoredFeedback[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500); if (!chunk.length) break; const want = new Set(chunk);
    await t.scan<StoredFeedback>(FEEDBACK_KIND, { policyId: { in: chunk } }, (b) => { for (const r of b) if (want.has(r.data.policyId)) out.push(r.data); }, { order: "desc" });
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
/** One remark or concern by id. */
export const feedbackRec = (t: WsTx, id: string): Promise<Rec<StoredFeedback> | null> => t.get<StoredFeedback>(FEEDBACK_KIND, id);
