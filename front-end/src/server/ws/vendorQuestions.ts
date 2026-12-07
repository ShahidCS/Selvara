/* Server-only. The company's own vendor questions: custom vendor questions, a paid add-on (owner decision of 2026-12-06, evening answers 4
   and 10; rules in lib/vendorQuestions.ts). Kept in the company's workspace records (kind vendor-question, ids CQ-n; no migration).
   - The add-on is on when the company's billing account lists it (an elevated super admin turns it on or off in the Admin Console:
     server/admin8.ts). It is read from the platform's records before the unit of work (connGuard.ts); a company reads only its own rows.
   - While it is on, a Company Admin adds, edits or retires the company's questions: at most 50 active, never the same text twice, each change
     audited (Vendor). While it is off every change is refused (deny by default) and the questions are kept.
   - Every vendor questionnaire sent while it is on (server/ws/vendors.ts, both ways of sending) adds the active questions after the tier's
     question set; the questionnaire keeps its own copy, so a later edit, retirement or turning the add-on off never changes it. */
import {
  ADDON_OFF, ADMIN_ONLY, DUPLICATE, EVIDENCE_MAX, MAX_ACTIVE, QUESTION_ID, QUESTION_MAX, QUESTION_MIN, TOO_MANY, activeQuestions, addOnOn, questionInput, sameText,
  type CustomQuestion,
} from "@/lib/vendorQuestions";
import type { VendorQuestion } from "@/lib/vendorPolicy";
import type { Account } from "../billing";
import { MemoryPlatStore, type PlatStore } from "../platstore";
import type { Deps } from "../types";
import { invalid, missing, ok, refuse, str, wsRoute, type WsHelpers } from "./common";
import type { WsTx } from "./store";

export const QUESTION_KIND = "vendor-question";
const pstoreOf = (d: Deps): PlatStore => (d.pstore ??= new MemoryPlatStore(d.store));
const adminOnly = (role: string) => (role === "admin" ? null : ADMIN_ONLY);
const ref = (id: string) => ({ record: { kind: QUESTION_KIND, id } });
const quoted = (q: { text: string; evidence: string }) => `"${q.text}"${q.evidence ? ` (evidence when Yes: ${q.evidence})` : ""}`;

/** Whether the company has custom vendor questions turned on: its billing account, read before the unit of work (connGuard.ts). */
export async function vendorQuestionsOn(d: Deps, a: { tenantId: string; id: string }): Promise<boolean> {
  const accounts = await pstoreOf(d).company(a.tenantId, a.id, d.now(), (v) => v.list<Account>("billing-account"));
  return addOnOn(accounts[0]?.data);
}
/** The company's questions, oldest first (retired ones included). */
export async function customQuestionsOf(t: WsTx): Promise<CustomQuestion[]> {
  return (await t.list<CustomQuestion>(QUESTION_KIND)).map((x) => x.data).sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3)));
}
/** The questions a questionnaire sent now adds after the tier's set: the active ones while the add-on is on, else none. */
export async function addedQuestions(t: WsTx, on: boolean): Promise<VendorQuestion[]> { return on ? activeQuestions(await customQuestionsOf(t)) : []; }

export function vendorQuestionRoutes(h: WsHelpers) {
  /** Company admins: the questions, whether the add-on is on, and the limits. */
  const get = wsRoute(h, null, async (d, _r, c) => {
    refuse(adminOnly(c.actor.role));
    const on = await vendorQuestionsOn(d, c.actor); // before the unit of work (connGuard.ts)
    return ok(await d.ws.tx(c.actor, d.now(), async (t) => ({
      on, questions: await customQuestionsOf(t), limits: { min: QUESTION_MIN, max: QUESTION_MAX, evidenceMax: EVIDENCE_MAX, active: MAX_ACTIVE },
    }), { readOnly: true }));
  });
  /** A change by a Company Admin while the add-on is on (deny by default): the role, then the add-on, before the unit of work. */
  const change = (fn: (t: WsTx, b: Record<string, unknown>, p: string[]) => Promise<unknown>) => wsRoute(h, null, async (d, r, c) => {
    refuse(adminOnly(c.actor.role));
    refuse((await vendorQuestionsOn(d, c.actor)) ? null : ADDON_OFF);
    return ok(await d.ws.tx(c.actor, d.now(), (t) => fn(t, r.body, r.path)));
  });
  const load = async (t: WsTx, raw: unknown) => {
    const id = str(raw, 12); if (!QUESTION_ID.test(id)) missing("Question");
    const rec = await t.get<CustomQuestion>(QUESTION_KIND, id); if (!rec) missing("Question");
    return rec!;
  };
  const input = (b: Record<string, unknown>) => { const q = questionInput(b); if ("error" in q) invalid(q.error); return q as { text: string; evidence: string }; };

  /** Adds a question: it is added to every questionnaire sent from now on. */
  const add = change(async (t, b) => {
    const q = input(b); const all = await customQuestionsOf(t); const active = all.filter((x) => x.status === "Active");
    if (active.length >= MAX_ACTIVE) invalid(TOO_MANY);
    if (active.some((x) => sameText(x.text, q.text))) invalid(DUPLICATE);
    const id = `CQ-${await t.next(QUESTION_KIND, 0)}`;
    const rec: CustomQuestion = { id, text: q.text, evidence: q.evidence, status: "Active", addedBy: t.actor.name, addedAt: t.now };
    await t.insert(QUESTION_KIND, id, rec);
    await t.audit("vendor.question.added", `${id}: ${quoted(q)} by ${t.actor.name}`, "Vendor", false, { ...ref(id), changes: { status: { from: null, to: "Active" } } });
    return rec;
  });
  /** Edits an active question's text or evidence. Questionnaires already sent keep the text they were sent with. */
  const edit = change(async (t, b, p) => {
    const rec = await load(t, p[2]); const cur = rec.data;
    if (cur.status !== "Active") invalid("A retired question cannot be edited. Add a new one instead.");
    const q = input(b);
    if (q.text === cur.text && q.evidence === cur.evidence) invalid("Nothing changed.");
    if ((await customQuestionsOf(t)).some((x) => x.id !== cur.id && x.status === "Active" && sameText(x.text, q.text))) invalid(DUPLICATE);
    const next: CustomQuestion = { ...cur, text: q.text, evidence: q.evidence, changedBy: t.actor.name, changedAt: t.now };
    await t.update(QUESTION_KIND, cur.id, next, rec.version);
    const changes = Object.fromEntries((["text", "evidence"] as const).filter((k) => cur[k] !== q[k]).map((k) => [k, { from: cur[k], to: q[k] }]));
    await t.audit("vendor.question.changed", `${cur.id}: ${quoted(cur)} → ${quoted(q)} by ${t.actor.name}`, "Vendor", false, { ...ref(cur.id), changes });
    return next;
  });
  /** Retires a question: it stays listed and is no longer added. */
  const retire = change(async (t, _b, p) => {
    const rec = await load(t, p[2]); const cur = rec.data;
    if (cur.status !== "Active") invalid("This question is already retired.");
    const next: CustomQuestion = { ...cur, status: "Retired", retiredBy: t.actor.name, retiredAt: t.now };
    await t.update(QUESTION_KIND, cur.id, next, rec.version);
    await t.audit("vendor.question.retired", `${cur.id}: ${quoted(cur)} by ${t.actor.name}`, "Vendor", false, { ...ref(cur.id), changes: { status: { from: "Active", to: "Retired" } } });
    return next;
  });
  return { "GET ws/vendor-questions": get, "POST ws/vendor-questions": add, "POST ws/vendor-questions/:id": edit, "POST ws/vendor-questions/:id/retire": retire };
}
