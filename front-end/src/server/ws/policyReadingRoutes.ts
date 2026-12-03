/* Server-only. WS6: My Work's policy viewer for any member with My Work ("me": admins, owners, analysts, employees; never an external auditor).
   - POST ws/me/policies/:id/view           serves the live version (its label, content hash, owner, approval date) and records that it did
   - POST ws/me/acknowledgements            (policies.ts) acknowledges it, only with that record (policyReading.ts assertRead)
   - POST ws/me/policies/:id/remarks        a remark on the version read, visible to the policy's owner
   - POST ws/me/policies/:id/concerns       a concern instead of acknowledging: the owner is told and the person's status is "Concern raised"
   - POST ws/me/feedback/:id                the thread: the policy's owner responds, the writer replies; each side is told
   Remarks and concerns are kept with the version (label and hash) they were written on. Only their writer and the policy's current owner see
   them (anyone else: 404). Every change is audited with the policy as its record; the text itself stays out of the audit log (it is shown
   only to the writer and the owner). */
import { CONCERN_MIN, NOTE_MAX, REMARK_MIN, ackStatusOf, noteBlock, type PolicyReading } from "@/lib/policyReading";
import type { Deps } from "../types";
import { invalid, missing, ok, str, txt, wsRoute, type WsHelpers } from "./common";
import { lapseEmergencies, live, type Policy } from "./policies";
import { FEEDBACK_KIND, ackOf, assertRead, contentHash, feedbackOfUser, feedbackRec, feedbackView, recordView, type StoredFeedback } from "./policyReading";
import { isoUtc, type Actor, type WsTx } from "./store";

const policyOf = async (t: WsTx, id: string) => (await t.get<Policy>("policy", id)) ?? missing("Policy");
const record = (id: string) => ({ record: { kind: "policy", id } });

export function policyReadingRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);

  /** Serves the live version to the person and records that it did (policy-view). */
  const view = wsRoute(h, "me", async (d, r, c) => tx(d, c, async (t) => {
    await lapseEmergencies(t);
    const p = (await policyOf(t, str(r.path[3], 20))).data; const l = live(p); if (!l) invalid("Only a published policy can be read here.");
    const me = t.actor; const hash = await contentHash(l!); const at = await recordView(t, p.id, l!, hash);
    const a = await ackOf(t, p.id, l!.ver, hash, me.id);
    const mine = (await feedbackOfUser(t, me.id)).filter((f) => f.policyId === p.id);
    const concern = mine.some((f) => f.type === "concern" && f.ver === l!.ver && f.hash === hash);
    const out: PolicyReading = { mode: "read", id: p.id, name: l!.name, ver: l!.ver, hash, body: l!.body, owner: p.owner, status: l!.status,
      approvedBy: l!.approvedBy, approvedOnBehalfOf: l!.approvedOnBehalfOf, approvedAt: l!.approvedAt ?? l!.publishedAt, publishedAt: l!.publishedAt, effective: l!.effective, emergency: l!.emergency,
      ack: a ? { at: a.at } : null, ackStatus: ackStatusOf(!!a, concern), feedback: mine.map((f) => feedbackView(f, p.ownerId, me.id)), viewedAt: at };
    return ok(out);
  }));

  /** A remark or a concern on the live version the person read (the hash they were shown, served to them). */
  const add = (type: "remark" | "concern") => wsRoute(h, "me", async (d, r, c) => tx(d, c, async (t) => {
    await lapseEmergencies(t);
    const p = (await policyOf(t, str(r.path[3], 20))).data; const l = live(p); if (!l) invalid("Only a published policy takes remarks and concerns.");
    const text = txt(r.body.text, NOTE_MAX + 1);
    const bad = noteBlock(text, type === "concern" ? CONCERN_MIN : REMARK_MIN, type === "concern" ? "A concern" : "A remark"); if (bad) invalid(bad);
    const hash = await assertRead(t, p.id, l!, r.body.hash);
    const me = t.actor; const id = `PF-${await t.next(FEEDBACK_KIND, 0)}`; const at = isoUtc(t.now);
    const f: StoredFeedback = { id, type, policyId: p.id, policyName: l!.name, ver: l!.ver, hash, userId: me.id, by: me.name, at, text, status: "Open", thread: [] };
    await t.insert(FEEDBACK_KIND, id, f);
    await t.audit(type === "concern" ? "policy.concern.raised" : "policy.remark.added", `${p.id} v${l!.ver} ${id} by ${me.name}`, "Policy", false,
      { ...record(p.id), changes: { [type]: { from: null, to: id }, contentHash: { from: null, to: hash } } });
    const link = `/ws/policies/${p.id}`;
    if (p.ownerId !== me.id) await t.notify(p.ownerId, type === "concern" ? `${me.name} raised a concern about policy ${p.id} ${l!.name} v${l!.ver}.` : `${me.name} added a remark on policy ${p.id} ${l!.name} v${l!.ver}.`, link);
    return ok(feedbackView(f, p.ownerId, me.id));
  }));

  /** The thread: the policy's current owner responds (the remark or concern is then Answered and its writer told); the writer replies (Open
   *  again, the owner told). Anyone else: not found. */
  const reply = wsRoute(h, "me", async (d, r, c) => tx(d, c, async (t) => {
    const rec = (await feedbackRec(t, str(r.path[3], 20))) ?? missing("Remark");
    const f = rec.data; const me = t.actor; const p = (await t.get<Policy>("policy", f.policyId))?.data;
    const owner = !!p && p.ownerId === me.id; if (!owner && f.userId !== me.id) missing("Remark");
    const text = txt(r.body.text, NOTE_MAX + 1); const bad = noteBlock(text, REMARK_MIN, "A reply"); if (bad) invalid(bad);
    const was = f.status; f.thread.push({ at: isoUtc(t.now), byId: me.id, by: me.name, byOwner: owner, text }); f.status = owner ? "Answered" : "Open";
    await t.update(FEEDBACK_KIND, rec.id, f, rec.version);
    await t.audit(owner ? "policy.feedback.responded" : "policy.feedback.replied", `${f.policyId} v${f.ver} ${f.id} by ${me.name}`, "Policy", false,
      { ...record(f.policyId), changes: { [`${f.type} ${f.id}`]: { from: was, to: f.status } } });
    if (owner && f.userId !== me.id) await t.notify(f.userId, `${me.name} responded to your ${f.type} on policy ${f.policyId} ${f.policyName} v${f.ver}.`, "/ws/work");
    if (!owner && p) await t.notify(p.ownerId, `${me.name} replied about policy ${f.policyId} ${f.policyName} v${f.ver}.`, `/ws/policies/${f.policyId}`);
    return ok(feedbackView(f, p?.ownerId ?? null, me.id));
  }));

  return {
    "POST ws/me/policies/:id/view": view, "POST ws/me/policies/:id/remarks": add("remark"), "POST ws/me/policies/:id/concerns": add("concern"),
    "POST ws/me/feedback/:id": reply,
  };
}
