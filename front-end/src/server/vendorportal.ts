/* Server-only. The standalone vendor assessment portal (production programme group 8b; inventory group 4, section 2B). A company admin or
   owner sends the assessment to a vendor contact's work email (Vendors, "Send questionnaire", by email). The contact opens the emailed link,
   confirms the invited address, receives a one-time code by email, then gives the second step of an authenticator app (GAP-055), and answers
   in a verified-visitor session (server/visitor.ts) that opens only that questionnaire. Needs email: without it the company cannot send by
   email and the portal says so.
   - Second step (GAP-055, owner's decision): every vendor contact uses an authenticator app (TOTP, RFC 6238, lib/totp.ts), with the same
     rules as company members (lib/accountSecurity.ts MFA: 5 tries, 10 single-use recovery codes, shown once, kept only as salted hashes). A
     contact without one (every contact before this release) adds one at their next sign-in, before any questionnaire data is returned; after
     that each sign-in asks for a code (or a recovery code). The secret is generated and checked here only, kept sealed with the server's
     secret in the company's records (kind vendor-mfa, one per contact address), and a used step is never accepted again. Enrolment, every
     failed code, recovery code use and five failures (which end the session) are in the company's audit log and the security log.
   - A contact who lost both the app and the recovery codes: a company admin asks to reset their authenticator and a different admin or owner
     approves it (four-eyes `vendor.portal.mfa-reset`, server/ws/vendors.ts). The approval removes the key and the recovery codes from the
     contact's record in the same unit of work, so they add an app again at their next sign-in. Every portal session belongs to one
     generation of the contact's authenticator (`gen`, raised by each new app and each reset): a session of an earlier generation ends at its
     next request, so no open session survives a reset.
   - While the company is suspended (owner decision) or closing (its closure's 30-day export window), and for any company that is not Active,
     every step and every questionnaire route answers "not available", open sessions included (server/closing.ts companyStopped);
     reactivating the company, or cancelling its closure, gives the portal back.
   - The link works until the questionnaire's expiry (30 days); a new link replaces the old one. Three addresses other than the invited one
     end the link (the company sends a new one). A new code for an address already tried in the last hour is not another address; it has the
     same hourly limits and the same answer as a code for the invited one.
   - Answers: Yes, Partially, No, Not applicable, a comment (2,000 characters), and evidence files checked like evidence (type, size,
     content). Critical questions answered Yes need evidence. While the company cannot accept files (no malware scanner, and unscanned files
     are not accepted; or no file storage), a comment stands in for the file (lib/vendorEvidence.ts): the answer is marked when it is
     submitted, the submission's audit entry names it, and the company sees "Evidence not attached". Submitting locks the answers; the company may ask for clarification on chosen
     questions, which reopens only those (each needs a new comment, and a "Yes" new evidence) and makes a new version.
   - Files go through the platform's upload check (server/upload, WS5): name, the vendor portal's allowlist (documents, spreadsheets,
     presentations and email; no pictures), the company's size limit, content and active content, and the malware scanner when one is
     configured (owner's decision D2, docs/security/CONTROLS.md DATA-09). They are stored privately and served only by the server (WS2,
     phase 1b, server/files/serve.ts): to the company's admins and owners (GET files/vendor-q/...), and to the vendor contact themselves,
     signed in with the second step, for the files now attached to their own questionnaire while its link is live (GET
     vendor-portal/files/<question>/<as>, at most 120 an hour), each view and download audited, attributed to the contact.
   - Everything the vendor does is written to the company's audit log, attributed to the vendor contact (masked address). GAP-056 (owner's
     decision): that includes each opening of the questionnaire (vendor.portal.viewed) and each draft save that changed an answer or comment
     (vendor.portal.draft_saved), recorded with the question ids only, never the answers or comments. A wrong emailed code is counted
     (server/visitor.ts, 5 tries a code), not recorded.
   - The questions (owner decision of 2026-12-06): each questionnaire keeps its own copy of the questions it was sent with (`questions`), the
     preset of the vendor's tier at that time (lib/vendorPolicy.ts: Critical and High the full assessment, Medium and Low the short one); a
     later tier change never touches a questionnaire already sent. One sent before this release has none and answers the short set.
   - The contact and their colleagues may answer at the same time: each answer keeps a revision (lib/answerRevisions.ts). A save carries the
     answers that page changed, each with the revision it saw; an answer changed since is kept, and the page is told (409, `conflicts`, with
     the questionnaire as it is now) so the person chooses. The other answers of the same save are stored.
   - An evidence file is replaced only by a page that shows it: an upload names the file it saw on the question (`had`, fileTag). When another
     file is there now, that file stays, the new one is not kept and the page gets the questionnaire as it is now (409). The audit entry of a
     replacement names both files.
   - Colleagues work for the contact who added them: any change of contact ends every colleague's access (endCollaborators), and an address
     outside the contact's own domain opens nothing. A session whose person may no longer act here ends at its next request. */
import { scalarText } from "@/server/text";
import { createHash, randomBytes } from "node:crypto";
import { FULL_QUESTIONS, SHORT_QUESTIONS, type VendorPreset, type VendorQuestion } from "@/lib/vendorPolicy";
import { QUESTION_ID } from "@/lib/vendorQuestions";
import { isoDayOf } from "@/lib/rulesWs";
import type { Req, Res } from "./core";
import { mailConfigured, maskEmail, sendMail } from "./mail";
import type { Deps } from "./types";
import { acceptUpload, outsideFilesAccepted, uploadLimitMb, type ScanRecord } from "./upload";
import { uploadLimitBytes } from "@/lib/uploadPolicy";
import type { VendorQuestionnaire } from "./ws/vendors";
import { WsConflict, WsRefused, type Actor, type Rec, type WsTx } from "./ws/store";
import { tellAboutRecord } from "./ws/common";
import { checkCode, codeAsked, dropVisitor, endVisitor, sendCode, upgradeVisitor, visitorOf, workEmailBlock, type WrongCode } from "./visitor";
import { seal, sha256Hex, unseal, same, randomId } from "./crypto";
import { logFailure, logSecurityEvent } from "./errors";
import { newSecret, otpauthUri, verifyTotp } from "@/lib/totp";
import { MFA } from "@/lib/accountSecurity";
import { generateRecoveryCodes } from "@/lib/me";
import { companyStopped, NOT_AVAILABLE } from "./closing";
import { FILE_AS, type FileAs } from "@/lib/fileAccess";
import { serveFile } from "./files/serve";
import { clarificationMissing, evidenceGap, evidenceMissing, hasEvidence } from "@/lib/vendorEvidence";
import { answerSave, conflictText, nextMark, revOf, type AnswerMark } from "@/lib/answerRevisions";
import { MFA_SETUP_EXPIRED, OTHER_QUESTIONNAIRE, OTHER_QUESTIONNAIRE_MSG, PORTAL_PAGE_OUTDATED, PORTAL_PAGE_OUTDATED_MSG, SECOND_STEP_FIRST, VENDOR_PAGE_HEADER } from "@/lib/vendorPage";

export type PortalQuestion = VendorQuestion;
/** The questions of a questionnaire sent before the question set presets: the short set. */
export const PORTAL_QUESTIONS: readonly PortalQuestion[] = SHORT_QUESTIONS;
/** Every question id of any set, for a first check before the questionnaire is read (the questionnaire's own list decides). */
const ANY_QID = new Set([...FULL_QUESTIONS, ...SHORT_QUESTIONS].map((q) => q.id));
/** A question id a questionnaire can have: one of the question sets', or one of the company's own (CQ-n, custom vendor questions). Which
 *  questions this questionnaire really has is checked against its own copy (editable). */
const knownQid = (id: string) => ANY_QID.has(id) || QUESTION_ID.test(id);
export type PortalAnswer = "" | "Y" | "P" | "N" | "NA";
export interface PortalItem extends AnswerMark { answer: PortalAnswer; comment: string; file?: { name: string; path: string; at: number; /** WS5 */ size?: number; sha256?: string; scan?: ScanRecord };
  /** Set when it was submitted: a "Yes" that needed a (new) file was sent with a comment, because files could not be accepted then. */ noFile?: true }
export interface Portal {
  email: string; tokenHash: string; expiresAt: number; due: string; fails: number; dead: boolean; /** the link cannot start a new sign-in after a submission */ linkUsed?: boolean;
  items: Record<string, PortalItem>; version: number; clarify: string[]; clarifyNote?: string; /** BP-025: the day it was last reopened for a clarification (missing before 2026-12-25) */ clarifyAt?: string; base?: Record<string, PortalItem>; history: { version: number; at: number }[];
  /** the questions it was sent with (its own copy) and their preset; missing on one sent before the presets (the short set) */ questions?: PortalQuestion[]; preset?: VendorPreset;
  /** phase 3c: colleagues the invited contact added to help answer */ collaborators?: PortalCollaborator[];
}
/** Phase 3c (review section 13.7): a colleague of the invited contact, at the same email domain, who helps answer. They get their own link
 *  and sign in the same way (emailed code, then an authenticator app); they may save answers and attach evidence but never submit, never
 *  add others and never see who else was added. Their access ends when the answers are submitted (`endedAt`), when the contact removes
 *  them, or when the company gives the questionnaire to another contact; a clarification or a new contact adds them again. */
export interface PortalCollaborator { email: string; tokenHash: string; addedAt: number; fails: number; dead?: boolean; endedAt?: number; endedWhy?: "submitted" | "removed" | "contact" }
export const COLLABORATORS_MAX = 5;
const domainOf = (email: string) => email.split("@").pop() ?? "";
/** The colleagues who may act now: not ended, their link not dead, and at the contact's own domain (never one an earlier contact left behind). */
export const activeCollabs = (p: Portal) => (p.collaborators ?? []).filter((c) => !c.endedAt && !c.dead && domainOf(c.email) === domainOf(p.email));
const activeCollab = (p: Portal, email: string) => activeCollabs(p).find((c) => c.email === email);
/** Ends every colleague's access: their links and open sessions stop. Returns who still had it (masked), for the audit entry. */
export function endCollaborators(p: Portal, now: number, why: "submitted" | "contact"): string[] {
  const ended = (p.collaborators ?? []).filter((c) => !c.endedAt && !c.dead); for (const c of ended) { c.endedAt = now; c.endedWhy = why; }
  return ended.map((c) => maskEmail(c.email));
}
/** Who may act on this questionnaire now: the invited contact, or a collaborator whose access has not ended. */
export const isContact = (p: Portal, email: string) => !!email && (email === p.email || !!activeCollab(p, email));
/** The address a link was sent to: the invited contact's, or a live collaborator's (an ended or dead one opens nothing). */
function linkFor(p: Portal, token: string): { email: string; collab?: PortalCollaborator } | null {
  const th = h(token); if (p.tokenHash === th) return { email: p.email };
  const c = activeCollabs(p).find((x) => x.tokenHash === th); return c ? { email: c.email, collab: c } : null;
}
/** The questions a portal questionnaire answers: its own copy, else (sent before the presets) the short set. */
export const questionsOf = (p: Pick<Portal, "questions">): readonly PortalQuestion[] => (Array.isArray(p.questions) && p.questions.length ? p.questions : PORTAL_QUESTIONS);
export type PortalQuestionnaire = VendorQuestionnaire & { portal?: Portal };
const ANSWERS: PortalAnswer[] = ["Y", "P", "N", "NA"];
const LABEL: Record<string, string> = { Y: "Yes", P: "Partially", N: "No", NA: "Not applicable" };
export const LINK_DAYS = 30; const DAY = 86_400_000;
const h = (v: string) => createHash("sha256").update(v).digest("hex");
const ok = (body?: unknown, cookies?: string[]): Res => ({ status: body === undefined ? 204 : 200, body, cookies });
const err = (status: number, error: string): Res => ({ status, body: { error } });
const s = (v: unknown, max = 300) => scalarText(v).slice(0, max).trim();
export const portalLink = (d: Deps, token: string) => `${d.site.origin}/vendor-portal#t=${token}`;
const NO_MAIL = "This portal needs email, which is not set up yet. Ask your contact at the company to send the questionnaire again later.";
const DEAD = "This link no longer works. Ask your contact at the company to send a new one.";

/** A new portal invitation on a questionnaire record (company side): the token is returned once, to be emailed. `qs`: the questions it is
 *  sent with (a new questionnaire: its tier's preset; a new link for one already sent only takes the token and expiry from it). */
export function newPortal(email: string, due: string, now: number, qs: readonly PortalQuestion[] = PORTAL_QUESTIONS, preset?: VendorPreset, days: number = LINK_DAYS): { portal: Portal; token: string } {
  const token = randomBytes(32).toString("base64url");
  // phase 3a: the link's life is the company's vendor.linkDays (7 to 30); the token index below is kept for the longest
  return { token, portal: { email, tokenHash: h(token), expiresAt: now + Math.min(LINK_DAYS, Math.max(1, days)) * DAY, due, fails: 0, dead: false, items: Object.fromEntries(qs.map((q) => [q.id, { answer: "", comment: "" }])), version: 0, clarify: [], history: [],
    questions: qs.map((q) => ({ ...q })), ...(preset ? { preset } : {}) } };
}
/** The answers as text, for the company's existing questionnaire views. */
export const portalAnswers = (p: Portal) => questionsOf(p).map((q) => { const i = p.items[q.id]; return i?.answer ? `${LABEL[i.answer]}${i.comment ? `: ${i.comment}` : ""}${i.file ? ` [evidence: ${i.file.name}]` : ""}${i.noFile ? ` [${evidenceGap(!!i.file).toLowerCase()}]` : ""}` : ""; });
/** The reopened question has a file the version before it did not have. */
const newFile = (p: Portal, id: string) => !!p.items[id]?.file && p.items[id].file!.path !== p.base?.[id]?.file?.path;
/** What the submission still needs. `files`: the company can accept files now; while it cannot, a comment stands in for the file. */
export const portalReadiness = (p: Portal, files = true) => {
  const qs = questionsOf(p);
  const unanswered = qs.filter((q) => !p.items[q.id]?.answer).length;
  const open = (id: string) => !p.clarify.length || p.clarify.includes(id); // only a reopened answer can still change
  const noEvidence = qs.filter((q) => q.critical && open(q.id) && p.items[q.id]?.answer === "Y" && !hasEvidence(p.items[q.id], files)).length;
  const clar = p.clarify.filter((id) => { const now = p.items[id]; const was = p.base?.[id]; return !now?.comment || now.comment === was?.comment || (now.answer === "Y" && !hasEvidence(now, files, newFile(p, id))); }).length;
  return { unanswered, noEvidence, clar, ready: !unanswered && !noEvidence && !clar };
};

/** Finds the questionnaire an invitation token belongs to (kv index set when it is sent). */
async function byToken(d: Deps, token: unknown): Promise<{ tenantId: string; qid: string } | null> {
  const t = s(token, 100); if (t.length < 20) return null;
  return (await d.store.kvGet<{ tenantId: string; qid: string }>("vportal", h(t))) ?? null;
}
export async function indexToken(d: Deps, token: string, tenantId: string, qid: string) { await d.store.kvSet("vportal", h(token), { tenantId, qid }, LINK_DAYS * DAY); }
const visitorActor = (tenantId: string, email: string, ip: string): Actor => ({ id: "", name: `Vendor contact ${maskEmail(email)}`, role: "vendor", tenantId, ip });
async function withQ<T>(d: Deps, tenantId: string, qid: string, a: Actor, work: (t: WsTx, rec: Rec<PortalQuestionnaire>, p: Portal) => Promise<T>): Promise<T | null> {
  return d.ws.tx(a, d.now(), async (t) => {
    const rec = await t.get<PortalQuestionnaire>("vendor-questionnaire", qid); if (!rec?.data.portal) return null;
    return work(t, rec, rec.data.portal);
  });
}
const refusal = (e: unknown): Res | null => (e instanceof WsRefused ? err(e.status, e.message) : e instanceof WsConflict ? err(409, e.message) : null);
const guard = (fn: (d: Deps, r: Req) => Promise<Res>) => async (d: Deps, r: Req): Promise<Res> => { try { return await fn(d, r); } catch (e) { const x = refusal(e); if (x) return x; throw e; } };
const live = (p: Portal, now: number) => !p.dead && p.expiresAt > now;
async function under(d: Deps, bucket: string, key: string, max: number) {
  const now = d.now(); const list = ((await d.store.kvGet<number[]>(bucket, key)) ?? []).filter((x) => now - x < 3600_000);
  if (list.length >= max) return false; await d.store.kvSet(bucket, key, [...list, now], 3600_000); return true;
}

/** A suspended, closing or closed company's portal answers "not available" (deny by default: only an Active company that is not closing is
 *  served; a failed check is an error, never a yes). */
const stoppedRes = async (d: Deps, tenantId: string): Promise<Res | null> => ((await companyStopped(d, tenantId)) ? err(403, NOT_AVAILABLE) : null);

/* ---------------- before sign-in: the link, the address, the code ---------------- */
const open = guard(async (d, r) => {
  const k = await byToken(d, r.body.token); if (!k) return err(404, DEAD);
  const shut = await stoppedRes(d, k.tenantId); if (shut) return shut;
  const v = await withQ(d, k.tenantId, k.qid, visitorActor(k.tenantId, "", r.ip), async (_t, rec, p) => (linkFor(p, s(r.body.token, 100)) && live(p, d.now()) && !p.linkUsed ? { customer: rec.data.customer, vendor: rec.data.vendor, due: p.due, expiresAt: p.expiresAt, mail: mailConfigured(d) } : null));
  return v ? ok(v) : err(404, DEAD);
});
const verifyEmail = guard(async (d, r) => {
  if (!mailConfigured(d)) return err(409, NO_MAIL);
  const k = await byToken(d, r.body.token); if (!k) return err(404, DEAD);
  const shut = await stoppedRes(d, k.tenantId); if (shut) return shut;
  const email = s(r.body.email, 254).toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err(400, "Enter a valid email address.");
  const block = workEmailBlock(email); if (block) return err(400, block);
  // addresses this link was tried with in the last hour (hashed): asking again for one of them is a new code, not another address
  const miss = h(`${h(s(r.body.token, 100))}|${email}`).slice(0, 40); const missed = d.now() - ((await d.store.kvGet<number>("vp-miss", miss)) ?? 0) < 3600_000;
  const out = await withQ(d, k.tenantId, k.qid, visitorActor(k.tenantId, email, r.ip), async (t, rec, p) => {
    const to = linkFor(p, s(r.body.token, 100));
    if (!to || !live(p, t.now) || p.linkUsed) return "dead" as const;
    if (email !== to.email) {
      // phase 3c: a collaborator's link ends on its own (the invited contact's link is not touched)
      if (missed) return "mismatch" as const; // a new code for the same address: not another address
      const k = to.collab ?? p; k.fails++; if (k.fails >= 3) k.dead = true; await t.update("vendor-questionnaire", rec.id, rec.data, rec.version);
      await t.audit(k.dead ? "vendor.portal.link_ended" : "vendor.portal.email_mismatch", `${rec.data.vendor} (${rec.id})${to.collab ? ", a collaborator's link" : ""}: attempt ${k.fails} of 3`, "Vendor");
      return k.dead ? ("dead" as const) : ("mismatch" as const);
    }
    return "ok" as const;
  });
  if (out === null || out === "dead") return err(404, DEAD);
  // a wrong address gets the same answer as the right one (no code is sent), so the reply never reveals the invited address
  const wait = err(429, "Too many codes asked for. Wait an hour, then try again."); // the same limits for both
  if (out === "mismatch") { // the address is kept first, so asking again for it stays one address whatever the limits say
    await d.store.kvSet("vp-miss", miss, d.now(), 3600_000); return (await codeAsked(d, r, email)) ? ok({ sent: true, to: maskEmail(email) }) : wait;
  }
  if (!(await sendCode(d, r, { tenantId: k.tenantId, purpose: "vendor-portal", subject: k.qid, email }, "the security questionnaire"))) return wait;
  return ok({ sent: true, to: maskEmail(email) });
});
const verifyCode = guard(async (d, r) => {
  const k = await byToken(d, r.body.token); if (!k) return err(404, DEAD);
  const shut = await stoppedRes(d, k.tenantId); if (shut) return shut;
  const email = s(r.body.email, 254).toLowerCase();
  // the session belongs to the contact's authenticator as it is now (a later reset or new app ends it)
  let now = { gen: 0, enrolled: false };
  const res = await checkCode(d, r, { tenantId: k.tenantId, purpose: "vendor-portal", subject: k.qid, email }, s(r.body.code, 12),
    async () => { now = await d.ws.tx(visitorActor(k.tenantId, email, r.ip), d.now(), (t) => mfaNow(t, email)); return { mfaGen: now.gen }; });
  if (res.ok === false) { if (res.wrong) await wrongCode(d, r, k, email, res.wrong); return err(400, res.error); }
  // GAP-055: the code opens nothing yet; the authenticator app comes next (added now when the contact has none)
  const enrolled = now.enrolled;
  await withQ(d, k.tenantId, k.qid, visitorActor(k.tenantId, email, r.ip), (t, rec) => t.audit("vendor.portal.code_verified", `${rec.data.vendor} (${rec.id}): emailed code accepted; ${enrolled ? "authenticator code" : "authenticator app set-up"} next`, "Vendor"));
  return ok({ ok: true, mfa: enrolled ? "challenge" : "enroll" }, [res.cookie]);
});

/** GAP-056 follow-up (owner's answer of 2026-12-05): a wrong emailed code tried against the live code of the invited address is recorded in the
 *  company's log (vendor.portal.code_failed) and the security log. A code goes only to the invited address, works for 5 tries and at most 5 are
 *  sent an hour (visitor.ts), so this writes at most 25 entries an hour for one contact; tries without a live code write nothing. */
async function wrongCode(d: Deps, r: Req, k: { tenantId: string; qid: string }, email: string, w: WrongCode) {
  logSecurityEvent({ event: "vendor-portal.code.failed", route: "POST vendor-portal/verify-code", ip: r.ip, subject: h(`log-subject|${email}`).slice(0, 16) }, d.now());
  await withQ(d, k.tenantId, k.qid, visitorActor(k.tenantId, email, r.ip), (t, rec) => t.audit("vendor.portal.code_failed",
    `${rec.data.vendor} (${rec.id}): emailed code not accepted (attempt ${w.attempt} of 5)${w.ended ? "; that code no longer works, a new one is needed" : ""}`, "Vendor"));
}

/* ---------------- the second step (GAP-055): an authenticator app, as for company members ---------------- */
type V = NonNullable<Awaited<ReturnType<typeof visitorOf>>>;
export const MFA_KIND = "vendor-mfa";
/** One contact's authenticator: the secret sealed with the server's secret, the last step used (no replay), and hashed recovery codes. */
export interface VendorMfa { contact: string; secret: string; lastStep: number; enrolledAt: number; codes: { salt: string; hash: string; usedAt?: number }[];
  /** Raised by each new app and each reset; a session of another generation ends (absent on records from before: 1). */ gen?: number;
  /** An approved reset emptied the record (no key, no codes): the contact adds an app again at the next sign-in. */ resetAt?: number }
export const mfaId = (email: string) => h(`vendor-mfa|${email}`).slice(0, 40);
const genOf = (m: VendorMfa | undefined | null) => (m ? m.gen ?? 1 : 0);
/** The contact's authenticator now: whether one is set up (a key is held) and its generation. */
export async function mfaNow(t: WsTx, email: string): Promise<{ gen: number; enrolled: boolean }> {
  const rec = await t.get<VendorMfa>(MFA_KIND, mfaId(email)); return { gen: genOf(rec?.data), enrolled: !!rec?.data.secret };
}
/** An approved reset (server/ws/vendors.ts): the key and every recovery code leave the record in the caller's unit of work, the generation
 *  rises (so every open portal session of the contact ends). False when the contact has no authenticator to reset. */
export async function resetContactMfa(t: WsTx, email: string): Promise<boolean> {
  const rec = await t.get<VendorMfa>(MFA_KIND, mfaId(email)); if (!rec?.data.secret) return false;
  await t.update(MFA_KIND, rec.id, { contact: rec.data.contact, secret: "", lastStep: 0, enrolledAt: 0, codes: [], gen: genOf(rec.data) + 1, resetAt: t.now } satisfies VendorMfa, rec.version);
  return true;
}
const FAIL_WINDOW_MS = 15 * 60_000;
const normCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, "");
const setupKey = (v: V) => h(`${v.tenantId}|${v.email}`).slice(0, 40);
/** Signed in with the emailed code, second step still to give. */
const ENDED = "Your session ended. Open the link from your email again.";
const pending = (fn: (d: Deps, r: Req, v: V) => Promise<Res>) => guard(async (d, r) => {
  const v = await visitorOf(d, r, "vendor-portal"); if (!v) return err(401, ENDED);
  const shut = await stoppedRes(d, v.tenantId); if (shut) return shut;
  if (v.mfa) return err(409, "You are already signed in.");
  if (!(await sameAuthenticator(d, r, v))) return err(401, ENDED);
  if (!(await stillTheirs(d, r, v))) return gone(d, r);
  return fn(d, r, v);
});
/** The questionnaire is no longer this person's (another contact, a colleague whose access ended, a dead link): their session ends here. */
async function gone(d: Deps, r: Req): Promise<Res> { await dropVisitor(d, r); return err(404, DEAD); }
const stillTheirs = async (d: Deps, r: Req, v: V) => !!(await withQ(d, v.tenantId, v.subject, visitorActor(v.tenantId, v.email, r.ip), async (t, _rec, p) => live(p, t.now) && isContact(p, v.email)));
const contactTx = <T,>(d: Deps, r: Req, v: V, work: (t: WsTx) => Promise<T>) => d.ws.tx(visitorActor(v.tenantId, v.email, r.ip), d.now(), work);
/** The session still belongs to the contact's authenticator as it is now; otherwise (a reset, or a new app since) it ends here. A session from
 *  before generations were kept has none and ends too (deny by default). */
async function sameAuthenticator(d: Deps, r: Req, v: V): Promise<boolean> {
  if (typeof v.mfaGen === "number" && (await contactTx(d, r, v, (t) => mfaNow(t, v.email))).gen === v.mfaGen) return true;
  await dropVisitor(d, r); return false;
}
/** A wrong second step: counted (atomically, per contact and company); the fifth in 15 minutes ends the session. Audited and logged. */
async function wrongSecond(d: Deps, r: Req, v: V, what: string): Promise<Res> {
  const n = await d.store.hit("vmfa-fail", setupKey(v), FAIL_WINDOW_MS);
  logSecurityEvent({ event: "vendor-portal.second-step.failed", route: "POST vendor-portal/mfa", ip: r.ip, subject: h(`log-subject|${v.email}`).slice(0, 16) }, d.now());
  const ended = n >= MFA.TRIES;
  await contactTx(d, r, v, (t) => t.audit(ended ? "vendor.portal.mfa.locked" : "vendor.portal.mfa.failed", `Vendor contact ${maskEmail(v.email)}: ${what} not accepted (attempt ${Math.min(n, MFA.TRIES)} of ${MFA.TRIES})${ended ? "; session ended" : ""}`, "Vendor"));
  if (ended) { await dropVisitor(d, r); return err(401, "Too many wrong codes. Open the link from your email again later."); }
  return err(400, "That code is not correct.");
}
/** The second step was given: the session is replaced by one that opens the questionnaire. */
async function secondDone(d: Deps, r: Req, v: V, how: string, gen: number, extra: Record<string, unknown> = {}): Promise<Res> {
  const cookie = await upgradeVisitor(d, r, "vendor-portal", { mfa: true, mfaGen: gen }); if (!cookie) return err(401, ENDED);
  await withQ(d, v.tenantId, v.subject, visitorActor(v.tenantId, v.email, r.ip), (t, rec) => t.audit("vendor.portal.signed_in", `${rec.data.vendor} (${rec.id}) with ${how}`, "Vendor"));
  return ok({ ok: true, ...extra }, [cookie]);
}
/** GAP-055: starts adding an authenticator app (a contact without one). The secret goes back once, to be scanned; it is kept sealed until
 *  confirmed with a code, for 10 minutes. */
const mfaEnroll = pending(async (d, r, v) => {
  if ((await contactTx(d, r, v, (t) => mfaNow(t, v.email))).enrolled) return err(409, "An authenticator app is already set up for this address. Enter its code.");
  const secret = newSecret();
  await d.store.kvSet("vmfa-setup", setupKey(v), await seal(d.secret, { secret }), MFA.SETUP_MS);
  return ok({ secret, uri: otpauthUri(secret, v.email) });
});
/** Confirms the new app with a code from it: the contact's authenticator is stored, recovery codes are issued once, the session opens. */
const mfaConfirm = pending(async (d, r, v) => {
  const raw = await d.store.kvGet<string>("vmfa-setup", setupKey(v));
  const setup = raw ? await unseal<{ secret: string }>(d.secret, raw) : null; if (!setup) return { status: 400, body: { error: "The set-up has expired. Start again.", code: MFA_SETUP_EXPIRED } };
  const code = s(r.body.code, 12).replace(/\s/g, ""); if (!code) return err(400, "Enter the 6-digit code.");
  const step = await verifyTotp(setup.secret, code, -1, d.now()); if (step === null) return wrongSecond(d, r, v, "authenticator set-up code");
  const codes = generateRecoveryCodes(MFA.RECOVERY_CODES);
  const hashed = await Promise.all(codes.map(async (c) => { const salt = randomId(8); return { salt, hash: await sha256Hex(`${salt}:${normCode(c)}`) }; }));
  const sealed = await seal(d.secret, setup.secret);
  const added = await contactTx(d, r, v, async (t) => {
    const cur = await t.get<VendorMfa>(MFA_KIND, mfaId(v.email));
    if (cur?.data.secret || genOf(cur?.data) !== v.mfaGen) return 0; // set up meanwhile, or reset since this session started
    const gen = genOf(cur?.data) + 1;
    const data: VendorMfa = { contact: maskEmail(v.email), secret: sealed, lastStep: step, enrolledAt: t.now, codes: hashed, gen };
    if (cur) await t.update(MFA_KIND, cur.id, data, cur.version); else await t.insert(MFA_KIND, mfaId(v.email), data); // after a reset, the emptied record is filled again
    await t.audit("vendor.portal.mfa.enrolled", `Vendor contact ${maskEmail(v.email)}: authenticator app added; ${codes.length} recovery codes issued`, "Vendor");
    return gen;
  });
  await d.store.kvDel("vmfa-setup", setupKey(v));
  if (!added) return err(409, "An authenticator app is already set up for this address. Enter its code.");
  return secondDone(d, r, v, "a newly added authenticator app", added, { recoveryCodes: codes });
});
/** The second step at each sign-in: a code from the contact's authenticator app (a step newer than the last one used), or a recovery code. */
const mfaVerify = pending(async (d, r, v) => {
  const code = s(r.body.code, 20); const recovery = r.body.recovery === true;
  if (!code) return err(400, recovery ? "Enter a recovery code." : "Enter the 6-digit code."); // not an attempt
  type Out = { none: true } | { bad: true } | { how: string; gen: number; left?: number };
  const out = await contactTx<Out>(d, r, v, async (t) => {
    const rec = await t.get<VendorMfa>(MFA_KIND, mfaId(v.email)); if (!rec?.data.secret || genOf(rec.data) !== v.mfaGen) return { none: true };
    const m = rec.data; const gen = genOf(m);
    if (recovery) {
      const n = normCode(code); if (n.length < 8) return { bad: true };
      for (const c of m.codes) if (!c.usedAt && same(await sha256Hex(`${c.salt}:${n}`), c.hash)) {
        c.usedAt = t.now; await t.update(MFA_KIND, rec.id, m, rec.version);
        const left = m.codes.filter((x) => !x.usedAt).length;
        await t.audit("vendor.portal.mfa.recovery_used", `Vendor contact ${m.contact}: a recovery code was used to sign in; ${left} left`, "Vendor");
        return { how: "a recovery code", gen, left };
      }
      return { bad: true };
    }
    const secret = await unseal<string>(d.secret, m.secret); if (!secret) return { bad: true };
    const step = await verifyTotp(secret, code, m.lastStep, t.now); if (step === null) return { bad: true };
    m.lastStep = step; await t.update(MFA_KIND, rec.id, m, rec.version);
    return { how: "an authenticator code", gen };
  });
  if ("none" in out) return err(409, "Set up an authenticator app first.");
  if ("bad" in out) return wrongSecond(d, r, v, recovery ? "recovery code" : "authenticator code");
  return secondDone(d, r, v, out.how, out.gen, out.left !== undefined ? { recoveryLeft: out.left } : {});
});

/* ---------------- signed in: one questionnaire ---------------- */
/** The signed-in contact; `files`: whether the company can accept their files now. */
type S = V & { files: boolean };
/** GAP-055: deny by default: nothing of the questionnaire is returned or changed until the second step was given in this session. */
const signedIn = (fn: (d: Deps, r: Req, v: S) => Promise<Res>) => guard(async (d, r) => {
  const v = await visitorOf(d, r, "vendor-portal"); if (!v) return err(401, ENDED);
  const shut = await stoppedRes(d, v.tenantId); if (shut) return shut;
  if (!v.mfa) return { status: 403, body: { error: "Enter the code from your authenticator app first.", code: SECOND_STEP_FIRST } };
  if (!(await sameAuthenticator(d, r, v))) return err(401, ENDED); // the authenticator was reset (or replaced) since this session signed in
  // a page acts only on the questionnaire it was loaded for (lib/vendorPage.ts); "" is a request that does not say (pages/api/[...path].ts)
  const page = r.headers[VENDOR_PAGE_HEADER.toLowerCase()];
  if (page === "" && r.method !== "GET") return { status: 409, body: { error: PORTAL_PAGE_OUTDATED_MSG, code: PORTAL_PAGE_OUTDATED } };
  if (page && page !== pageMark(v)) return { status: 409, body: { error: OTHER_QUESTIONNAIRE_MSG, code: OTHER_QUESTIONNAIRE } };
  return fn(d, r, { ...v, files: d.files.configured && (await outsideFilesAccepted(d, v.tenantId)) });
});
/** An opaque mark of one contact on one company's questionnaire: what the page names, and what the browser ties unsaved answers to. */
const pageMark = (v: Pick<V, "tenantId" | "subject" | "email">) => h(`vendor-page|${v.tenantId}|${v.subject}|${v.email}`).slice(0, 24);
/** A link was opened: whether this browser's session, if any, is for the link's own questionnaire and address, and whether the link still starts
 *  a sign-in. Nothing else about the link's questionnaire is said, so the page can ask before it leaves the open one. */
const link = guard(async (d, r) => {
  const token = s(r.body.token, 100); const k = await byToken(d, token);
  const to = k && !(await stoppedRes(d, k.tenantId)) ? await withQ(d, k.tenantId, k.qid, visitorActor(k.tenantId, "", r.ip), async (_t, _rec, p) => { const x = linkFor(p, token); return x && { email: x.email, works: live(p, d.now()) && !p.linkUsed }; }) : null;
  const v = await visitorOf(d, r, "vendor-portal");
  const open = !!v?.mfa && !(await stoppedRes(d, v.tenantId)) && (await sameAuthenticator(d, r, v)) && (await stillTheirs(d, r, v));
  const same = open && !!k && k.tenantId === v.tenantId && k.qid === v.subject && (!to || to.email === v.email);
  return ok({ session: !open ? "none" : same ? "same" : "other", works: !!to?.works, mail: mailConfigured(d) });
});
/** Signing out ends the session of the questionnaire the page shows. A page of another one, still open in another tab, ends nothing. */
const signOut = guard(async (d, r) => {
  const page = r.headers[VENDOR_PAGE_HEADER.toLowerCase()]; const v = page ? await visitorOf(d, r, "vendor-portal") : null;
  return v && page !== pageMark(v) ? { status: 409, body: { error: OTHER_QUESTIONNAIRE_MSG, code: OTHER_QUESTIONNAIRE } } : endVisitor(d, r);
});
const view = (rec: Rec<PortalQuestionnaire>, p: Portal, v: S) => ({
  page: pageMark(v),
  /** phase 3c: the invited contact submits and manages collaborators; a collaborator only answers */ lead: v.email === p.email,
  collaborators: v.email === p.email ? activeCollabs(p).map((c) => ({ email: c.email, addedAt: c.addedAt })) : [],
  id: rec.id, customer: rec.data.customer, vendor: rec.data.vendor, due: p.due, status: rec.data.status, version: p.version, clarify: p.clarify, clarifyNote: rec.data.status === "Reopened" ? p.clarifyNote ?? rec.data.note ?? "" : "",
  questions: questionsOf(p), preset: p.preset ?? "short", items: Object.fromEntries(Object.entries(p.items).map(([k, i]) => [k, { answer: i.answer, comment: i.comment, rev: revOf(i), file: i.file ? { name: i.file.name, id: fileTag(i.file) } : null }])), readiness: portalReadiness(p, v.files), files: v.files, expiresAt: p.expiresAt,
});
/** GAP-056: a list of question ids for an audit entry (never the answers or comments), at most 20 named. */
export const idList = (ids: string[]) => (ids.length > 20 ? `${ids.slice(0, 20).join(", ")} and ${ids.length - 20} more` : ids.join(", "));
const get = signedIn(async (d, r, v) => {
  const out = await withQ(d, v.tenantId, v.subject, visitorActor(v.tenantId, v.email, r.ip), async (t, rec, p) => {
    if (!live(p, d.now()) || !isContact(p, v.email)) return null;
    await t.audit("vendor.portal.viewed", `${rec.data.vendor} (${rec.id}) version ${p.version}, ${rec.data.status}`, "Vendor"); // GAP-056
    return { ...view(rec, p, v), uploadMax: uploadLimitBytes(await uploadLimitMb(t)) };
  });
  return out ? ok(out) : gone(d, r);
});
/** Names the file on a question for the page (the storage path itself never leaves the server); "" when there is none. */
const fileTag = (f: PortalItem["file"]) => (f ? h(`vendor-file|${f.path}`).slice(0, 16) : "");
/** What the vendor may change now: everything before the first submission, only the questions reopened for clarification afterwards. */
const editable = (rec: Rec<PortalQuestionnaire>, p: Portal) => (rec.data.status === "Sent" ? questionsOf(p).map((q) => q.id) : rec.data.status === "Reopened" ? p.clarify : []);
/** Saves the answers a page sends. Each is decided on its own (answerSave): one changed since the page saw it stays as it is saved and is
 *  named in `conflicts`; the others are stored. A page that sends no revisions sends every answer and never replaces a newer one. */
const draft = signedIn(async (d, r, v) => {
  const items = (r.body.items && typeof r.body.items === "object" ? r.body.items : {}) as Record<string, { answer?: unknown; comment?: unknown; rev?: unknown }>;
  const me = h(`answered|${v.email}`).slice(0, 16);
  const out = await withQ(d, v.tenantId, v.subject, visitorActor(v.tenantId, v.email, r.ip), async (t, rec, p) => {
    if (!live(p, t.now) || !isContact(p, v.email)) return null;
    const can = editable(rec, p); if (!can.length) throw new WsRefused("These answers were submitted. Your contact can ask for a clarification if they need more.", 409);
    const changed: string[] = []; const conflicts: string[] = []; let paged = false;
    for (const id of can) {
      const x = Object.prototype.hasOwnProperty.call(items, id) ? items[id] : null; if (!x || typeof x !== "object") continue;
      const a = String(x.answer ?? "") as PortalAnswer; const was = p.items[id];
      const answer = ANSWERS.includes(a) ? a : ""; const comment = s(x.comment, 2000); if (x.rev !== undefined) paged = true;
      const verdict = answerSave({ mark: was, blank: !was?.answer && !was?.comment }, { same: answer === (was?.answer ?? "") && comment === (was?.comment ?? ""), blank: !answer && !comment, rev: x.rev }, me);
      if (verdict === "same") continue;
      if (verdict === "conflict") { conflicts.push(id); continue; }
      p.items[id] = { answer, comment, ...(was?.file ? { file: was.file } : {}), ...nextMark(was, x.rev, me) }; changed.push(id);
    }
    if (changed.length) {
      await t.update("vendor-questionnaire", rec.id, rec.data, rec.version);
      // GAP-056 (owner's decision): each save that changed something is recorded with the question ids only, never the answers or comments
      await t.audit("vendor.portal.draft_saved", `${rec.data.vendor} (${rec.id}) version ${p.version}: ${idList(changed)}`, "Vendor");
    }
    if (conflicts.length) await t.audit("vendor.portal.draft_conflict", `${rec.data.vendor} (${rec.id}) version ${p.version}: ${idList(conflicts)} changed since the page was opened; the saved answers were kept`, "Vendor");
    return { view: view(rec, p, v), conflicts, paged };
  });
  if (!out) return gone(d, r);
  return out.conflicts.length ? { status: 409, body: { ...out.view, error: conflictText(out.conflicts, out.paged), conflicts: out.conflicts } } : ok(out.view);
});
const upload = signedIn(async (d, r, v) => {
  if (!d.files.configured) return err(409, "File uploads are not set up yet. Describe the evidence in the comment instead.");
  const qid = s(r.path[2], 10); if (!knownQid(qid)) return err(404, "Question not found.");
  if (!(await under(d, `vupload-${v.tenantId}`, h(v.email).slice(0, 32), 60))) return err(429, "Too many files in the last hour. Please wait, then try again.");
  // WS5: the platform's upload check for the vendor portal surface (documents, spreadsheets, presentations and email; no pictures). A
  // refusal is recorded in the customer's audit log, attributed to the vendor contact, and answered 422 (also a security event, core.ts).
  const f = await acceptUpload(d, visitorActor(v.tenantId, v.email, r.ip), r, "vendor-portal", qid); const bytes = f.bytes;
  const path = `${v.tenantId}/vendor-q/${v.subject}/${qid}-${randomBytes(6).toString("hex")}.${f.ext}`; let replaced = ""; let stored = false;
  const had = r.query?.had?.[0]; // the file the page showed ("" for none; missing counts as none)
  const out = await withQ(d, v.tenantId, v.subject, visitorActor(v.tenantId, v.email, r.ip), async (t, rec, p) => {
    if (!live(p, t.now) || !isContact(p, v.email)) return null;
    if (!editable(rec, p).includes(qid)) throw new WsRefused("This answer cannot change now.", 409);
    const there = p.items[qid]?.file;
    if (there && s(had, 40) !== fileTag(there)) {
      await t.audit("vendor.portal.file_conflict", `${rec.data.vendor} (${rec.id}) ${qid}: ${there.name} was attached since the page was opened and stays; ${f.name} was not added`, "Vendor");
      return { conflict: { ...view(rec, p, v), error: had === undefined ? `This page is out of date, so your file was not added. ${qid} already has a file (${there.name}). Reload the page, then replace it if needed.`
        : `${there.name} was attached to ${qid} after you opened this page, so your file was not added. To use yours instead, choose Replace file.` } };
    }
    await d.files.put(path, bytes, f.type); stored = true;
    const old = there?.path; replaced = old && old !== p.base?.[qid]?.file?.path ? old : ""; // a submitted version's file stays
    p.items[qid] = { ...p.items[qid], file: { name: f.name, path, at: t.now, size: f.size, sha256: f.sha256, scan: f.scan } }; delete p.items[qid].noFile;
    await t.update("vendor-questionnaire", rec.id, rec.data, rec.version);
    await t.audit("vendor.portal.file_added", `${rec.data.vendor} (${rec.id}) ${qid}: ${f.name}${there ? `, in place of ${there.name}` : ""}`, "Vendor");
    return { view: view(rec, p, v) };
  }).catch(async (e) => { if (stored) await d.files.remove([path]).catch(() => undefined); throw e; }); // nothing is left behind when the change fails
  if (!out) return gone(d, r);
  if ("conflict" in out) return { status: 409, body: out.conflict };
  if (replaced) await d.files.remove([replaced]).catch(() => undefined); // a file replaced before submission is not kept
  return ok(out.view);
});
/** WS2: the vendor contact views or downloads a file they attached (as: view, download or preview). Only in their own signed-in session with
 *  the second step (signedIn), only on their own questionnaire while its link is live, only the file now on that question (a file replaced
 *  before submission is gone). At most 120 opens an hour per contact. Each view and download is audited, attributed to the contact. */
const ownFile = signedIn(async (d, r, v) => {
  const as = r.path[3] as FileAs; if (!FILE_AS.includes(as)) return err(404, "Not found.");
  const qid = s(r.path[2], 10); if (!knownQid(qid)) return err(404, "Question not found.");
  if (!(await under(d, `vopen-${v.tenantId}`, h(v.email).slice(0, 32), 120))) return err(429, "Too many files opened in the last hour. Please wait, then try again.");
  const out = await withQ(d, v.tenantId, v.subject, visitorActor(v.tenantId, v.email, r.ip), async (t, rec, p) => {
    if (!live(p, t.now) || !isContact(p, v.email)) return null;
    const f = p.items[qid]?.file; if (!f) return err(404, "File not found.");
    return serveFile(d, r, t, { surface: "vendor-portal", recordId: rec.id, recordLabel: `version ${p.version}`, recordVersion: rec.version, fileId: qid, name: f.name, path: f.path, sha256: f.sha256, cat: "Vendor" }, as);
  });
  return out ?? gone(d, r);
});
const submit = signedIn(async (d, r, v) => {
  const out = await withQ(d, v.tenantId, v.subject, visitorActor(v.tenantId, v.email, r.ip), async (t, rec, p) => {
    if (!live(p, t.now) || !isContact(p, v.email)) return null;
    if (!editable(rec, p).length) throw new WsRefused("These answers were already submitted.", 409);
    if (v.email !== p.email) throw new WsRefused("Only the person the questionnaire was sent to submits it. Your answers are saved for them.", 403); // phase 3c
    const rd = portalReadiness(p, v.files);
    if (rd.unanswered) throw new WsRefused(`${rd.unanswered} question${rd.unanswered === 1 ? "" : "s"} still need${rd.unanswered === 1 ? "s" : ""} an answer.`, 400);
    if (rd.noEvidence) throw new WsRefused(evidenceMissing(rd.noEvidence, v.files), 400);
    if (rd.clar) throw new WsRefused(clarificationMissing(v.files), 400);
    const clarified = rec.data.status === "Reopened";
    const bare = questionsOf(p).filter((q) => p.items[q.id]?.answer === "Y" && (clarified ? p.clarify.includes(q.id) && !newFile(p, q.id) : q.critical && !p.items[q.id].file)).map((q) => q.id);
    for (const id of editable(rec, p)) { if (bare.includes(id)) p.items[id].noFile = true; else delete p.items[id]?.noFile; }
    p.version++; p.history.push({ version: p.version, at: t.now }); p.clarify = []; delete p.base; delete p.clarifyNote; p.linkUsed = true; // a clarification sends a new link
    const ended = endCollaborators(p, t.now, "submitted"); // phase 3c
    rec.data.status = "Submitted"; rec.data.submittedAt = new Date(t.now).toISOString().slice(0, 10); rec.data.answers = portalAnswers(p);
    await t.update("vendor-questionnaire", rec.id, rec.data, rec.version);
    await t.audit(clarified ? "vendor.questionnaire.clarified" : "vendor.questionnaire.submitted", `${rec.data.vendor} (${rec.id}) version ${p.version}, through the vendor portal${bare.length ? `; evidence not attached for ${idList(bare)} (files could not be accepted)` : ""}`, "Vendor");
    if (ended.length) await t.audit("vendor.portal.collaborators_ended", `${rec.data.vendor} (${rec.id}): ${ended.join(", ")}, at submission`, "Vendor");
    await tellAboutRecord(t, [rec.data.sentById], "vendors", `/ws/vendors/${encodeURIComponent(rec.data.vendorId)}`, `${rec.data.vendor} ${clarified ? "sent a clarification on" : "submitted"} the security questionnaire (version ${p.version}).${bare.length ? ` ${bare.length} answer${bare.length === 1 ? " says" : "s say"} Yes without the evidence attached, because files could not be accepted.` : ""}`);
    return view(rec, p, v);
  });
  return out ? ok(out) : gone(d, r);
});

/** Phase 3c: the invited contact adds a colleague at the same email domain to help answer, while answers can still change. The colleague
 *  gets their own link by email. At most COLLABORATORS_MAX at a time; the company is told. */
const addCollaborator = signedIn(async (d, r, v) => {
  if (!mailConfigured(d)) return err(409, NO_MAIL);
  const email = s(r.body.email, 254).toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err(400, "Enter a valid email address.");
  const block = workEmailBlock(email); if (block) return err(400, block);
  if (!(await under(d, `vcollab-${v.tenantId}`, h(v.email).slice(0, 32), 10))) return err(429, "Too many colleagues added in the last hour. Please wait, then try again.");
  const token = randomBytes(32).toString("base64url");
  const out = await withQ(d, v.tenantId, v.subject, visitorActor(v.tenantId, v.email, r.ip), async (t, rec, p) => {
    if (!live(p, t.now) || !isContact(p, v.email)) return null;
    if (v.email !== p.email) throw new WsRefused("Only the person the questionnaire was sent to adds colleagues.", 403);
    if (!editable(rec, p).length) throw new WsRefused("These answers were submitted, so nobody can be added now.", 409);
    if (domainOf(email) !== domainOf(p.email)) throw new WsRefused(`Add a colleague with an address at ${domainOf(p.email)}.`, 400);
    if (email === p.email || activeCollab(p, email)) throw new WsRefused("This person can already answer.", 409);
    const list = (p.collaborators ?? []).filter((c) => c.email !== email); // someone added again replaces their ended entry
    if (activeCollabs(p).length >= COLLABORATORS_MAX) throw new WsRefused(`At most ${COLLABORATORS_MAX} colleagues can help at a time.`, 409);
    p.collaborators = [...list, { email, tokenHash: h(token), addedAt: t.now, fails: 0 }];
    await t.update("vendor-questionnaire", rec.id, rec.data, rec.version);
    await t.audit("vendor.portal.collaborator_added", `${rec.data.vendor} (${rec.id}): ${maskEmail(email)} added by ${maskEmail(v.email)}`, "Vendor");
    await tellAboutRecord(t, [rec.data.sentById], "vendors", `/ws/vendors/${encodeURIComponent(rec.data.vendorId)}`, `${rec.data.vendor}: the contact added a colleague (${maskEmail(email)}) to help answer the security questionnaire.`);
    return { q: rec.data, view: view(rec, p, v) };
  });
  if (!out) return gone(d, r);
  await indexToken(d, token, v.tenantId, v.subject);
  const sent = await sendMail(d, email, { t: "vendor-collaborator", company: out.q.customer, vendor: out.q.vendor, link: portalLink(d, token), due: out.q.portal!.due, until: isoDayOf(out.q.portal!.expiresAt) }, { tenantId: v.tenantId, actor: `Vendor contact ${maskEmail(v.email)}`, ip: r.ip });
  return ok({ ...out.view, sent: sent.sent });
});
/** Phase 3c: the invited contact removes a colleague; their link and any open session stop at once. */
const removeCollaborator = signedIn(async (d, r, v) => {
  const email = s(r.body.email, 254).toLowerCase();
  const out = await withQ(d, v.tenantId, v.subject, visitorActor(v.tenantId, v.email, r.ip), async (t, rec, p) => {
    if (!live(p, t.now) || !isContact(p, v.email)) return null;
    if (v.email !== p.email) throw new WsRefused("Only the person the questionnaire was sent to removes colleagues.", 403);
    const c = activeCollab(p, email); if (!c) throw new WsRefused("This person is not helping on this questionnaire.", 404);
    c.endedAt = t.now; c.endedWhy = "removed"; await t.update("vendor-questionnaire", rec.id, rec.data, rec.version);
    await t.audit("vendor.portal.collaborator_removed", `${rec.data.vendor} (${rec.id}): ${maskEmail(email)} removed by ${maskEmail(v.email)}`, "Vendor");
    return view(rec, p, v);
  });
  return out ? ok(out) : gone(d, r);
});

/* ---------------- the company side: sending by email, the link again, clarification, evidence downloads ---------------- */
/** Sends (or sends again) the portal link by email. Returns whether it went out. */
export async function mailPortal(d: Deps, r: Req, actor: Actor, q: PortalQuestionnaire, token: string, clarify = false) {
  await indexToken(d, token, actor.tenantId, q.id);
  return sendMail(d, q.portal!.email, clarify ? { t: "vendor-clarify", company: q.customer, vendor: q.vendor, link: portalLink(d, token), until: isoDayOf(q.portal!.expiresAt) } : { t: "vendor-invite", company: q.customer, vendor: q.vendor, link: portalLink(d, token), due: q.portal!.due, until: isoDayOf(q.portal!.expiresAt) }, { tenantId: actor.tenantId, actor: actor.name, ip: r.ip });
}
/** Tells whoever could answer until now that the questionnaire is no longer theirs (cancelled, or given to another contact). The change is
 *  already saved: an email that cannot go out never makes it look refused. */
export async function mailClosed(d: Deps, r: Req, actor: Actor, q: PortalQuestionnaire, to: string[], how: "cancelled" | "contact") {
  for (const email of to) await sendMail(d, email, { t: "vendor-closed", company: q.customer, vendor: q.vendor, how }, { tenantId: actor.tenantId, actor: actor.name, ip: r.ip }).catch((e) => logFailure("vendor contact email", e));
}

export function vendorPortalRoutes(): Record<string, (d: Deps, r: Req) => Promise<Res>> {
  return {
    "POST vendor-portal/open": open, "POST vendor-portal/verify-email": verifyEmail, "POST vendor-portal/verify-code": verifyCode, "POST vendor-portal/link": link,
    "POST vendor-portal/mfa/enroll": mfaEnroll, "POST vendor-portal/mfa/confirm": mfaConfirm, "POST vendor-portal/mfa/verify": mfaVerify,
    "GET vendor-portal/questionnaire": get, "POST vendor-portal/collaborators": addCollaborator, "POST vendor-portal/collaborators/remove": removeCollaborator, "POST vendor-portal/draft": draft, "POST vendor-portal/files/:q": upload, "GET vendor-portal/files/:q/:as": ownFile, "POST vendor-portal/submit": submit,
    "POST vendor-portal/sign-out": signOut,
  };
}
export const ANSWER_LABEL = LABEL;
