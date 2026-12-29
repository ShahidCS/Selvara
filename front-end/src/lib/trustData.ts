/* Mutable demo state for Trust Center admin, Questionnaires, Commitments and Reports (the prototype kept these as module-level `let`s).
 * Seed extracted from the source with scripts/extract-source.js (src/data/trustSeed.json). Mutate in an event handler, wsLog, then bumpData(). */
import seed from "@/data/trustSeed.json";
import { sectionsOf, type StatedIdentity, type TrustSections } from "@/lib/trustSections";
import type { AnswerShown, AnswerVisibility } from "@/lib/answerLibrary";
import { presetQuestions } from "@/lib/vendorPolicy";

const PRODUCTION = (process.env.NEXT_PUBLIC_API_MODE || "mock") === "http"; // production fills these from the server (services/ws.ts)
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
/** The seed in the demonstration; empty in production. */
const demo = <T,>(x: T, empty: T): T => (PRODUCTION ? empty : clone(x));

export const TRUST_FAQ: { q: string; a: string }[] = demo(seed.TRUST_FAQ, []);
export const TRUST_SUBPROC: { name: string; purpose: string; region: string }[] = demo(seed.TRUST_SUBPROC, []);
export const TRUST_UPDATES: { at: string; title: string }[] = demo(seed.TRUST_UPDATES, []);
/** `people`: each viewer, their own NDA state (F1-02: the NDA is accepted per person, never for the whole account) and the documents granted
 *  to them (GAP-061: per person; the account's `access` is only the union, for display). Production sends `access` as document names for
 *  display and `accessIds` as the references. */
export interface TrustViewer { /** production: how a change names this viewer (BP-034) */ key?: string; /** BP-038: what they stated in their request */ stated?: StatedIdentity; email: string; nda: string; access?: string[]; /** phase 3a: the day this person's grant ends (production) */ until?: string }
export interface TrustAccount { id?: string; company: string; domain: string; nda: string; viewers: string[]; people?: TrustViewer[]; access: string | string[]; accessIds?: string[]; status: string }
/** A document list as the seed and older records hold it ("A, B" or a list; "—" is none). */
export const docList = (a: string | string[] | undefined): string[] => (Array.isArray(a) ? a : String(a ?? "").split(",").map((x) => x.trim())).filter((x) => x && x !== "—");
/** GAP-061: the account's viewers, each with what is granted to them. A viewer from before per-person grants keeps what the account held. */
export const viewersOf = (a: TrustAccount): TrustViewer[] =>
  (a.people ?? a.viewers.map((email): TrustViewer => ({ email, nda: "Pending" }))).map((p) => ({ ...p, access: p.access ?? (a.status === "Active" ? docList(a.access) : []) }));
/** `resourceId` empty and `resource` "Documents under NDA": a request that names no document; the approver chooses which to grant. */
export interface TrustRequest { /** BP-038: what the requester stated; missing on a request from before */ stated?: StatedIdentity; resourceId?: string; id: string; who: string; company: string; resource: string; reason: string; at: string; enteredBy?: string }
export interface TrustDecision { at: string; who: string; resource: string; decision: string; by: string; note: string }
export interface TrustChat { at: string; who: string; q: string; a: string }
/** Reassignable collections live on one object so every module sees the current value. */
export const TRUST: {
  accounts: TrustAccount[]; requests: TrustRequest[]; decisions: TrustDecision[];
  activity: { at: string; who: string; what: string }[]; modeHist: { at: string; who: string; change: string }[];
  blocked: string[]; chatbot: boolean; chats: TrustChat[];
  /** What visitors can see (F1-02). Defaults: everything except the live control status. */ sections: TrustSections;
} = {
  accounts: demo(seed.TRUST_ACCOUNTS, []), requests: demo(seed.TRUST_REQUESTS, []), decisions: demo(seed.TRUST_DECISIONS, []),
  activity: demo(seed.TRUST_ACTIVITY, []), modeHist: demo(seed.TRUST_MODEHIST, []), blocked: demo(seed.TRUST_BLOCKED, []),
  chatbot: seed.TRUST_CHATBOT, chats: demo(seed.TRUST_CHATS, []), sections: sectionsOf(null),
};

/** `author`/`editedBy`: who wrote or last changed the answer (never allowed to verify it); `verifiedBy`: the different admin/owner who did. */
export interface AnswerLibEntry { id?: string; q: string; a: string; verified: boolean; uses: number; author?: string; editedBy?: string; verifiedBy?: string;
  /** BP-039 (lib/answerLibrary.ts answerShown): the demonstration's own record. */ visibility?: AnswerVisibility; published?: { q: string; a: string; by: string; at: string };
  /** Production: who may see it now, and the open request to make it public, as the server sends them. */ shown?: AnswerShown; pendingPublish?: string }
export const ANSWER_LIB: AnswerLibEntry[] = demo(seed.ANSWER_LIB, []);
export const KB_DOCS: { id?: string; name: string; type: string; /** WS2: what the server lets this person do with the file */ can?: import("@/lib/fileAccess").FileCan }[] = demo(seed.KB_DOCS, []);
/** Records a vendor's answer to question `i` (the source mutated VENDOR_Q on every input event). */
export function setVendorAnswer(i: number, answer: string) { VENDOR_Q[i].a = answer; }
/** The demonstration's vendor persona (Vendor role) answers a Medium-tier vendor's questionnaire: the short preset (owner decision of
 *  2026-12-06: Critical and High vendors answer the full assessment, Medium and Low the short one; lib/vendorPolicy.ts). Every question needs
 *  an answer, as on the server. Production fills the questionnaires sent to the member from the server (services/ws.ts g4Meta.assigned). */
export const DEMO_VENDOR_Q_TIER = "Medium";
export const VENDOR_Q: { id: string; q: string; a: string; required: boolean }[] = demo(presetQuestions(DEMO_VENDOR_Q_TIER).map((x) => ({ id: x.id, q: x.text, a: "", required: true })), []);

export const INCIDENT: { active: boolean; started: string | null; startedBy?: string; closedBy?: string; summary?: string; deadline?: string; overdue?: boolean } = { active: false, started: null };
export const STANDARD_TERMS: { term: string; val: string }[] = demo(seed.STANDARD_TERMS, []);

/** "On demand" was missing from the source list although the form branch and the seeded "Audit evidence pack" use it (made reachable). */
export const REPORT_FREQ: string[] = [...clone(seed.REPORT_FREQ), ...(seed.REPORT_FREQ.includes("On demand") ? [] : ["On demand"])];
/** `held` (GAP-092): recipients no longer inside the company's verified domains; a held schedule is never sent. */
export interface SchedPack { id?: string; name: string; freq: string; detail: string; recip: string; next: string; external?: boolean; approvedBy?: string; approvalId?: string; held?: string[];
  /** who set it up: it delivers with their rights as they are at the time (lib/reportPacks.ts scheduleHold; `byRole`: the demonstration) */ by?: string; byRole?: string; /** production: why it is held now, from the server */ heldFor?: string }
export const SCHED_PACKS: SchedPack[] = (process.env.NEXT_PUBLIC_API_MODE || "mock") === "http" ? [] : clone(seed.SCHED_PACKS); // production: from the server
/** GAP-092: the company's verified email domains (a Company Admin asked, a different one approved). The demonstration starts with its own. */
export interface CompanyDomain { domain: string; requestedBy: string; approvedBy: string; approvalId?: string; at?: number }
export const COMPANY_DOMAINS: CompanyDomain[] = (process.env.NEXT_PUBLIC_API_MODE || "mock") === "http" ? [] : [{ domain: "northwind.example", requestedBy: "Jordan Avery", approvedBy: "Casey Morgan" }];
