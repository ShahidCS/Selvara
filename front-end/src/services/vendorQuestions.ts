/* The company's own vendor questions in the browser (custom vendor questions, a paid add-on; rules in lib/vendorQuestions.ts). Production: the
   server decides every change (server/ws/vendorQuestions.ts) and adds the active questions to every questionnaire it sends while the add-on
   is on. The demonstration applies the same rules to this browser tab's state: the demonstration company has the add-on turned on, a Company
   Admin persona adds, edits or retires questions, each change recorded, and the demonstration's questionnaires add them
   (features/vendors/services/vendors.ts). Contract: docs/security/SOD_MATRIX.md, Vendor rows. */
import {
  ADDON_OFF, ADMIN_ONLY, DUPLICATE, EVIDENCE_MAX, MAX_ACTIVE, QUESTION_MAX, QUESTION_MIN, TOO_MANY, activeQuestions, questionInput, sameText, type CustomQuestion,
} from "@/lib/vendorQuestions";
import type { VendorQuestion } from "@/lib/vendorPolicy";
import { wsLog } from "@/lib/audit";
import { getActor, SodError } from "@/lib/sod";
import { bumpData, createStore } from "@/lib/store";
import { apiFetch, viaApi } from "./http";
import { wsPost } from "./ws";

export interface VendorQuestionsView { on: boolean; questions: CustomQuestion[]; limits: { min: number; max: number; evidenceMax: number; active: number } }
const LIMITS = { min: QUESTION_MIN, max: QUESTION_MAX, evidenceMax: EVIDENCE_MAX, active: MAX_ACTIVE };

/** Demonstration: this tab's questions and whether the add-on is on (it is, for the demonstration company). */
export const demoVendorQuestions = createStore<{ on: boolean; questions: CustomQuestion[]; next: number }>({ on: true, questions: [], next: 1 });
/** Demonstration (tests): turn the add-on on or off for the demonstration company, as the Selvara team would. */
export const setDemoAddOn = (on: boolean) => demoVendorQuestions.set({ on });
export const resetDemoVendorQuestions = () => demoVendorQuestions.set({ on: true, questions: [], next: 1 });
/** Demonstration: the questions a questionnaire sent now adds after the tier's set (none while the add-on is off). */
export const demoAddedQuestions = (): VendorQuestion[] => (demoVendorQuestions.get().on ? activeQuestions(demoVendorQuestions.get().questions) : []);

const me = () => getActor();
const quoted = (q: { text: string; evidence: string }) => `"${q.text}"${q.evidence ? ` (evidence when Yes: ${q.evidence})` : ""}`;
/** Demonstration: a change by a Company Admin persona while the add-on is on (deny by default), in the same order as the server. */
function demoChange<T>(fn: (s: ReturnType<typeof demoVendorQuestions.get>) => T): T {
  if (me().base !== "admin") throw new SodError(ADMIN_ONLY);
  if (!demoVendorQuestions.get().on) throw new SodError(ADDON_OFF);
  const out = fn(demoVendorQuestions.get()); bumpData(); return out;
}
const input = (text: unknown, evidence: unknown) => { const q = questionInput({ text, evidence }); if ("error" in q) throw new SodError(q.error); return q; };
const find = (id: string) => { const q = demoVendorQuestions.get().questions.find((x) => x.id === id); if (!q) throw new SodError("Question not found."); return q; };
const put = (q: CustomQuestion) => demoVendorQuestions.set((s) => ({ questions: s.questions.map((x) => (x.id === q.id ? q : x)) }));

/** The questions (company admins), whether the add-on is on, and the limits. */
export function getVendorQuestions(): Promise<VendorQuestionsView> {
  return viaApi<VendorQuestionsView>(() => {
    if (me().base !== "admin") throw new SodError(ADMIN_ONLY);
    const s = demoVendorQuestions.get(); return { on: s.on, questions: s.questions.map((x) => ({ ...x })), limits: { ...LIMITS } };
  }, () => apiFetch<VendorQuestionsView>("/ws/vendor-questions"));
}

/** Adds a question: it is added to every questionnaire sent from now on. */
export function addVendorQuestion(text: string, evidence = ""): Promise<CustomQuestion> {
  return viaApi(() => demoChange((s) => {
    const q = input(text, evidence); const active = s.questions.filter((x) => x.status === "Active");
    if (active.length >= MAX_ACTIVE) throw new SodError(TOO_MANY);
    if (active.some((x) => sameText(x.text, q.text))) throw new SodError(DUPLICATE);
    const rec: CustomQuestion = { id: `CQ-${s.next}`, text: q.text, evidence: q.evidence, status: "Active", addedBy: me().name, addedAt: Date.now() };
    demoVendorQuestions.set({ questions: [...s.questions, rec], next: s.next + 1 });
    wsLog("vendor.question.added", `${rec.id}: ${quoted(q)} by ${me().name}`, "Vendor");
    return rec;
  }), () => wsPost<CustomQuestion>("/ws/vendor-questions", { text, evidence }));
}

/** Edits an active question. Questionnaires already sent keep the text they were sent with. */
export function editVendorQuestion(id: string, text: string, evidence = ""): Promise<CustomQuestion> {
  return viaApi(() => demoChange((s) => {
    const cur = find(id); if (cur.status !== "Active") throw new SodError("A retired question cannot be edited. Add a new one instead.");
    const q = input(text, evidence);
    if (q.text === cur.text && q.evidence === cur.evidence) throw new SodError("Nothing changed.");
    if (s.questions.some((x) => x.id !== id && x.status === "Active" && sameText(x.text, q.text))) throw new SodError(DUPLICATE);
    const next: CustomQuestion = { ...cur, text: q.text, evidence: q.evidence, changedBy: me().name, changedAt: Date.now() }; put(next);
    wsLog("vendor.question.changed", `${id}: ${quoted(cur)} → ${quoted(q)} by ${me().name}`, "Vendor");
    return next;
  }), () => wsPost<CustomQuestion>(`/ws/vendor-questions/${encodeURIComponent(id)}`, { text, evidence }));
}

/** Retires a question: it stays listed and is no longer added. */
export function retireVendorQuestion(id: string): Promise<CustomQuestion> {
  return viaApi(() => demoChange(() => {
    const cur = find(id); if (cur.status !== "Active") throw new SodError("This question is already retired.");
    const next: CustomQuestion = { ...cur, status: "Retired", retiredBy: me().name, retiredAt: Date.now() }; put(next);
    wsLog("vendor.question.retired", `${id}: ${quoted(cur)} by ${me().name}`, "Vendor");
    return next;
  }), () => wsPost<CustomQuestion>(`/ws/vendor-questions/${encodeURIComponent(id)}/retire`, {}));
}
