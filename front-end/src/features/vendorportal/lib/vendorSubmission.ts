/* Vendor submission model + pure rules for the external vendor assessment portal (board: vendor-assessment-portal).
 * No workspace RBAC, no audit-log import: this surface is used by unauthenticated external people. Everything here is a UI convenience;
 * the real server must re-evaluate every rule (see docs/guides/checklist/vendorportal.md, Security notes). */
import questions from "@/data/vendorQuestions.json";
import invite from "@/features/vendorportal/data/vendorInviteSeed.json";
import { randInt, safeFileName, type UploadRule } from "@/lib/security";
import { SURFACE_TYPES, UPLOAD_MAX_BYTES, precheckUpload } from "@/lib/uploadPolicy";
import { PRESET_LABEL, presetFor, presetQuestions } from "@/lib/vendorPolicy";

export type Answer = "Y" | "P" | "N" | "NA";
export const ANSWERS: { value: Answer; label: string }[] = [
  { value: "Y", label: "Yes" }, { value: "P", label: "Partially" }, { value: "N", label: "No" }, { value: "NA", label: "Not applicable" },
];
export interface VendorQuestion { domain: string; id: string; text: string; critical: boolean; evidence: string }
export type FileStatus = "scanning" | "clean" | "blocked";
/** Only the (sanitised) file name is kept. Content is never read; `hash` is assigned by the server (files are not scanned for malware). */
export interface VendorFile { name: string; status: FileStatus; why?: string; hash?: string }
export type SubmissionStatus = "draft" | "submitted" | "clarification";
export interface SubmissionItem { answer: Answer; comment: string; file?: { name: string; hash?: string } }
export interface VendorSubmission { ref: string; ver: number; items: Record<string, SubmissionItem>; status: SubmissionStatus }

/** The demonstration's invitation is for a Critical-tier vendor, so it answers the full assessment (owner decision of 2026-12-06: Critical and
 *  High vendors the full set, Medium and Low the short one; lib/vendorPolicy.ts). Production sends each questionnaire's own copy. */
export const QUESTIONS: VendorQuestion[] = presetQuestions(invite.tier);
export const CLARIFICATIONS = questions.clarifications as Record<string, string>;
export const INVITE = { customerName: invite.customerName, vendorSubject: invite.vendorSubject, expiresAt: invite.expiresAt, dueAt: invite.dueAt, clarifyBy: invite.clarifyBy, tier: invite.tier, preset: PRESET_LABEL[presetFor(invite.tier)] };

export const MAX_COMMENT = 2000;
export const IDLE_MS = 15 * 60 * 1000;
export const SCAN_MS = 1200;
/** WS5: the vendor portal surface of the platform's upload policy (lib/uploadPolicy.ts): documents, spreadsheets, presentations and email, 4 MB. */
export const VENDOR_UPLOAD_RULE: UploadRule = { maxBytes: UPLOAD_MAX_BYTES, exts: [...SURFACE_TYPES["vendor-portal"]] };
export const PREFILL_UPLOAD_RULE: UploadRule = { maxBytes: 5 * 1024 * 1024, exts: ["xlsx", "csv"] };

/** Board copy (verbatim). Unknown invite, wrong address and expired link all share MSG.unverified (no account enumeration). */
export const MSG = {
  emailInvalid: "Enter a valid email address.",
  emailPersonal: "Personal email addresses cannot be used. Use your company email.",
  emailTemporary: "Temporary email addresses cannot be used.",
  unverified: "We couldn’t verify this request. Check the address, or ask your contact to resend it.",
  codeFormat: "Enter the 6-digit code.",
  codeWrong: "That code did not work.",
  generic: "Something went wrong. Please try again.",
};

export const CONTROLS = [
  "Link with a random token; works until the date it names, or until the answers are submitted",
  "Email must match the invited contact; mismatches get the same message as an invalid link",
  "Personal and temporary email domains rejected",
  "Email code plus an authenticator app (added at the first sign-in; recovery codes as backup) before any data is shown",
  "5 wrong codes void the link; requests rate-limited per IP",
  "Vendor sees only their own questionnaire; access checked on the server for every request",
  "Uploads: allow-listed types, 4 MB limit, type and content checked, stored privately (demonstration: not scanned for malware)",
  "Comments are plain text, length-limited and encoded on display",
  "Session cookie HttpOnly, Secure, SameSite=Strict; ends 15 minutes after the last saved change",
  "Every view, answer, upload and submission written to the audit log",
  "Portal included in the annual penetration test scope",
];

/** "g•••@domain" (board mask()). */
export function maskEmail(e: string): string {
  const p = String(e).split("@");
  if (p.length < 2) return "•••";
  return p[0].slice(0, 1) + "•••@" + p.slice(1).join("@");
}

const FREE = ["gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "hotmail.com", "outlook.com", "live.com", "msn.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "zoho.com", "gmx.com", "mail.com", "yandex.com", "mail.ru", "qq.com", "163.com", "rediffmail.com"];
const DISP = ["mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org", "yopmail.com", "trashmail.com", "maildrop.cc"];
export type MailType = "work" | "personal" | "disposable";
export function mailType(email: string): MailType {
  const d = String(email).trim().toLowerCase().split("@")[1] || "";
  if (DISP.includes(d)) return "disposable";
  if (FREE.includes(d) || /^(gmail|yahoo|hotmail|outlook|live|icloud|aol|proton)\.(com|net|co\.[a-z]{2}|[a-z]{2})$/.test(d)) return "personal";
  return "work";
}

/** Demo reference id (VQ-2026-NNNNNN). The real server issues it; never derive anything security-relevant from it. */
export const newRef = () => "VQ-2026-" + String(100000 + randInt(900000));

export type Answers = Record<string, Answer>;
export type Files = Record<string, VendorFile>;

export interface Readiness { answered: number; total: number; missingEv: number; unverified: number; ready: boolean; note: string; /** The question ids behind the current blocker (unanswered, missing evidence, or prefilled and unchecked), so the page can link to them. */ blocking: string[] }
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export function readiness(ans: Answers, files: Files, pre: Record<string, boolean>, qs: VendorQuestion[] = QUESTIONS): Readiness {
  const answered = qs.filter((q) => ans[q.id]).length;
  const evIds = qs.filter((q) => q.critical && ans[q.id] === "Y" && files[q.id]?.status !== "clean").map((q) => q.id);
  const missingEv = evIds.length;
  const unverified = Object.keys(pre).length;
  const total = qs.length;
  const ready = answered === total && missingEv === 0 && unverified === 0;
  const note = ready ? "Ready to submit. Answers become read-only after submission."
    : answered < total ? `${plural(total - answered, "question still needs", "questions still need")} an answer.`
    : missingEv ? `${plural(missingEv, '"Yes" answer on a required item still needs', '"Yes" answers on required items still need')} evidence attached.`
    : `${plural(unverified, "prefilled answer still needs", "prefilled answers still need")} checking (change or re-select each one).`;
  const blocking = ready ? [] : answered < total ? qs.filter((q) => !ans[q.id]).map((q) => q.id) : missingEv ? evIds : qs.filter((q) => pre[q.id]).map((q) => q.id);
  return { answered, total, missingEv, unverified, ready, note, blocking };
}

export interface ClarBase { notes: Record<string, string>; files: Record<string, string> }
/** Clarification rule (board): new text, different from the previous one; any "Yes" needs a clean file with a different name. */
export function clarReadiness(ids: string[], ans: Answers, notes: Record<string, string>, files: Files, base: ClarBase, ver: number) {
  const missing = ids.filter((id) => {
    const f = files[id];
    return !(notes[id] || "").trim() || notes[id] === (base.notes[id] || "")
      || (ans[id] === "Y" && !(f && f.status === "clean" && f.name !== (base.files[id] || "")));
  }).length;
  const ready = missing === 0;
  return { missing, ready, note: ready ? `Ready to send. This creates version ${ver + 1}; version ${ver} is kept.` : `${plural(missing, "answer still needs", "answers still need")} a new clarification and, for "Yes", new evidence.` };
}

/** The file types a rule accepts, for people: "PDF, DOCX, XLSX, PNG or JPG". */
export const allowedTypes = (rule: UploadRule) => { const t = rule.exts.map((x) => x.toUpperCase()); return t.length > 1 ? `${t.slice(0, -1).join(", ")} or ${t[t.length - 1]}` : t.join(""); };
export const maxMb = (rule: UploadRule) => Math.round(rule.maxBytes / 1024 / 1024);
/** WS5: why the vendor portal refuses an evidence file (name, type or size, as the server would say it), the sentence after
 *  "<name> can't be attached.", or null. The demonstration never reads the file's content. */
export const evidenceProblem = (file: { name: string; size: number }): string | null => precheckUpload(file, "vendor-portal", VENDOR_UPLOAD_RULE.maxBytes);
export const displayName = (n: string) => safeFileName(n, "file");
