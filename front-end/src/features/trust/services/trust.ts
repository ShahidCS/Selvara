/* Trust Center API stubs (source lines 3326-3442). Mock mode mutates the in-memory state; the caller does wsLog/toast/bumpData.
 * CONTRACT (docs/security/SOD_MATRIX.md section 3, Trust): every admin action needs admin/owner (assertRole); making a resource PUBLIC is a four-eyes approval
 * (approver is not the editor/requester); BLOCKLISTED DOMAINS CANNOT BE APPROVED (enforced here, the source ignored the blocklist); approving an access request
 * needs an approver who is not the requester; the anonymous request-access form enqueues into the admin pending queue (rate limited, reason stored, clamped).
 * Violations throw SodError. The real API MUST enforce all of it plus tenant isolation, NDA before private documents are served, expiring links,
 * and rate limiting / bot protection + server-side answer filtering for the public chatbot. */
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { approvals, getApproval, requestApproval } from "@/lib/approvals";
import { payloadStr, registerApprovalHandler } from "@/lib/approvalKit";
import { assertNotSelf, assertRole, getActor, SodError } from "@/lib/sod";
import { nowStamp } from "@/lib/format";
import { fmtDay, parseDay } from "@/lib/grcSod";
import { isoDayOf } from "@/lib/rulesWs";
import { settingOf } from "@/lib/governance";
import { clampText, isEmail } from "@/lib/security";
import { ANSWER_LIB, TRUST, TRUST_FAQ, TRUST_UPDATES, viewersOf, type TrustViewer } from "@/lib/trustData";
import { NO_PUBLISH_APPROVER } from "@/lib/requestPath";
import { canAskDocs, isNdaDoc, NDA_DOCS, NEEDS_FILE, noAnswerText, publishBlock, recentUpdates, sectionLabel, statedIdentity, type TrustSection } from "@/lib/trustSections";
import { apiFetch, viaApi } from "@/services/http";
import { assertDeciders } from "@/services/deciders";
import { isPublicAnswer } from "@/lib/answerLibrary";
import { notifyDemo } from "@/lib/demoNotices";
import { API_ON } from "@/lib/rbac";
import { wsPost, wsUpload } from "@/services/ws";

const enc = encodeURIComponent;
const today = () => nowStamp().slice(0, 10);

/** BP-039: what the public page's FAQ holds: its own entries and the library answers made public (production: the server sends the list). */
export const faqEntries = (): { q: string; a: string }[] => (API_ON ? TRUST_FAQ : [...TRUST_FAQ, ...ANSWER_LIB.filter(isPublicAnswer).map((a) => ({ q: a.q, a: a.a }))]);
/** What the page lists under Updates (production: the server sends the list). The demonstration adds its own publications to the seeded ones. */
export const publicUpdates = (): { at: string; title: string }[] => (API_ON ? TRUST_UPDATES : [...recentUpdates(DATA.trust.filter((t) => t.publishedAt)).map((u) => ({ ...u, at: fmtDay(parseDay(u.at)!) })), ...TRUST_UPDATES].slice(0, 5));
/** source trustBotAnswer: best keyword overlap among the public FAQ, none while that section is hidden; null when nothing scores. Pure text matching, no generation. */
export function botAnswer(q: string): string | null {
  const ql = q.toLowerCase();
  let best: { a: string } | null = null, bestScore = 0;
  const pool = TRUST.sections.faq ? faqEntries() : [];
  pool.forEach((a) => {
    const words = a.q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);
    const score = words.filter((w) => ql.includes(w)).length;
    if (score > bestScore) { bestScore = score; best = a; }
  });
  return bestScore >= 1 && best ? (best as { a: string }).a : null;
}
/** Domain part of an email, lower-cased ("M.Park@FreeMail.Example" -> "freemail.example"). */
export const domainOf = (who: string) => String(who ?? "").trim().toLowerCase().split("@").pop() || "";
/** Blocklist match on the whole domain or any parent domain (case-insensitive; the source compared case-sensitively with endsWith). */
export const isBlockedWho = (who: string) => { const d = domainOf(who); return TRUST.blocked.some((b) => { const x = String(b).trim().toLowerCase(); return !!x && (d === x || d.endsWith("." + x)); }); };
const gate = (what: string) => assertRole(what, "admin", "owner");
const stillPending = (id?: string) => !!id && getApproval(id)?.status === "Pending";
const APPROVERS = ["admin", "owner"];

registerApprovalHandler("trust.publish", {
  apply: (ap) => {
    const name = payloadStr(ap, "name"); const by = ap.approvals.map((x) => x.by).join(", ");
    const t = DATA.trust.find((x) => x.name === name); if (!t) throw new SodError("Resource not found.");
    if (t.needsFile) throw new SodError(NEEDS_FILE);
    t.access = "Public"; t.approvedBy = by; t.publishedAt = new Date().toISOString(); delete t.publishPending;
    wsLog("trust.visibility.changed", `${name} → Public (approved by ${by}; requested by ${ap.requestedBy})`, "Policy");
    tellSubscribers(name);
  },
  closed: (ap) => { const t = DATA.trust.find((x) => x.name === payloadStr(ap, "name")); if (t) delete t.publishPending; },
});

/* What visitors can see (security fix F1-02): showing the live control status is a four-eyes approval; every other change is immediate. */
registerApprovalHandler("trust.section-controls", {
  apply: (ap) => {
    const by = ap.approvals.map((x) => x.by).join(", "); TRUST.sections.controls = true;
    TRUST.modeHist.unshift({ at: today(), who: by, change: `${sectionLabel("controls")} shown to visitors (approved by ${by})` });
    wsLog("trust.section.changed", `${sectionLabel("controls")} → shown (approved by ${by}; requested by ${ap.requestedBy})`, "Policy");
  },
});
/** The pending request to show the live control status, in the demonstration. */
export const sectionsPendingDemo = () => approvals.get().list.find((a) => a.kind === "trust.section-controls" && a.status === "Pending" && a.expiresAt > Date.now())?.id ?? null;
export function setSection(section: TrustSection, on: boolean) {
  return viaApi<{ section: TrustSection; on: boolean; pending: boolean }>(() => {
    gate("changing what visitors can see");
    const label = sectionLabel(section);
    if (section === "controls" && on && sectionsPendingDemo()) throw new SodError("Showing the live control status is already awaiting approval.");
    if (TRUST.sections[section] === on) throw new SodError(`${label} is already ${on ? "shown" : "hidden"}.`);
    if (section === "controls" && on) {
      assertDeciders(APPROVERS, [], NO_PUBLISH_APPROVER);
      requestApproval({ kind: "trust.section-controls", title: "Show the live control status on the Trust Center", subject: "section-controls", payload: { section: "controls" }, needs: 1, approverRoles: APPROVERS, forbid: [getActor().name] });
      TRUST.modeHist.unshift({ at: today(), who: getActor().name, change: `Asked to show ${label.toLowerCase()} to visitors (needs a second admin or owner)` });
      return { section, on: false, pending: true };
    }
    TRUST.sections = { ...TRUST.sections, [section]: on };
    TRUST.modeHist.unshift({ at: today(), who: getActor().name, change: `${label} ${on ? "shown to" : "hidden from"} visitors` });
    return { section, on, pending: false };
  }, () => wsPost<{ section: TrustSection; on: boolean; pending: boolean }>("/ws/trust/sections", { section, on }));
}

/** Why this pending request cannot be approved by the signed-in person (null = may approve). Shared with the UI so the button shows the same reason. */
export function approveBlockReason(r: { who: string; enteredBy?: string }): string | null {
  if (isBlockedWho(r.who)) return "Blocked domain: this request cannot be approved. Unblock the domain first (audited) or deny the request.";
  const me = getActor();
  if (!["admin", "owner"].includes(me.base)) return "Only admin or owner can approve access requests.";
  if ([r.who, r.enteredBy].filter(Boolean).some((x) => me.name.toLowerCase() === String(x).toLowerCase())) return "Segregation of duties: you raised this request, so another admin or owner must approve it.";
  return null;
}
export const NO_GRANT = "Select at least one document under NDA to grant.";
/** Approves a request, granting the documents under NDA the approver chose (`docs`: indexes into DATA.trust); none chosen is refused.
 *  The requester then accepts the NDA themselves before opening them (never marked signed here). */
export function approveRequest(id: string, docs: number[]) {
  return viaApi(() => {
    gate("approving a Trust Center access request");
    const r = TRUST.requests.find((x) => x.id === id);
    if (!r) return null;
    if (isBlockedWho(r.who)) { wsLog("trust.access.approve.denied", r.who + " (blocked domain)", "Policy"); throw new SodError("Blocked domain: this request cannot be approved."); }
    assertNotSelf("you raised this request, so another admin or owner must approve it", r.who, r.enteredBy);
    const names = [...new Set(docs)].map((i) => DATA.trust[i]).filter((t) => t && isNdaDoc(t.access)).map((t) => String(t.name));
    if (!names.length) throw new SodError(NO_GRANT);
    const actor = getActor().name; const until = isoDayOf(Date.now() + settingOf<number>(null, "trust.grantDays") * 86_400_000);
    TRUST.requests = TRUST.requests.filter((x) => x.id !== id);
    TRUST.decisions.unshift({ at: today(), who: r.who, resource: `${r.resource}: ${names.join(", ")}`, decision: "Approved", by: actor, note: "" });
    const acc = TRUST.accounts.find((a) => domainOf(r.who) === a.domain.toLowerCase());
    if (acc) {
      /* GAP-061: the chosen documents go to the requester only; colleagues on the account keep exactly what was granted to them */
      const revoked = acc.status !== "Active";
      const people = revoked ? [] : viewersOf(acc);
      const me = people.find((p) => p.email === r.who);
      if (me) { me.access = [...new Set([...(me.access ?? []), ...names])]; me.until = until; if (r.stated) me.stated = r.stated; } else people.push({ email: r.who, nda: "Pending", access: names, until, stated: r.stated });
      acc.people = people; acc.viewers = people.map((p) => p.email); acc.access = [...new Set(people.flatMap((p) => p.access ?? []))]; acc.status = "Active";
    } else TRUST.accounts.push({ company: r.company, domain: domainOf(r.who) || "—", nda: "Pending", viewers: [r.who], people: [{ email: r.who, nda: "Pending", access: names, until, stated: r.stated }], access: names, status: "Active" });
    return { ...r, resource: names.join(", ") };
  }, async () => {
    const r = TRUST.requests.find((x) => x.id === id) ?? null;
    await wsPost(`/ws/trust/requests/${enc(id)}/approve`, { resourceIds: docs.map((i) => DATA.trust[i]?.id).filter(Boolean) });
    return r ? { ...r, resource: docs.map((i) => DATA.trust[i]?.name).filter(Boolean).join(", ") } : null;
  });
}
export function denyRequest(id: string, note: string) {
  return viaApi(() => {
    gate("denying a Trust Center access request");
    const r = TRUST.requests.find((x) => x.id === id);
    if (!r) return null;
    TRUST.requests = TRUST.requests.filter((x) => x.id !== id);
    TRUST.decisions.unshift({ at: today(), who: r.who, resource: r.resource, decision: "Denied", by: getActor().name, note });
    return r;
  }, async () => { const r = TRUST.requests.find((x) => x.id === id) ?? null; await wsPost(`/ws/trust/requests/${enc(id)}/deny`, { note }); return r; });
}
export function revokeAccount(i: number, reason = "") {
  return viaApi(() => {
    gate("revoking Trust Center access");
    const a = TRUST.accounts[i];
    if (!a) return null;
    if (a.status === "Revoked") throw new SodError("Access is already revoked.");
    if (clampText(reason, 300).length < 10) throw new SodError("Give a reason of at least 10 characters.");
    a.status = "Revoked"; a.viewers = []; a.people = []; a.access = [];
    return a;
  }, () => wsPost<(typeof TRUST.accounts)[number] | null>(`/ws/trust/accounts/${enc(TRUST.accounts[i]?.id ?? "")}/revoke`, { reason }));
}
/** BP-034: revokes one viewer of an account at once, with a reason; colleagues keep theirs. The demonstration names a viewer by address. */
export function revokeViewer(i: number, v: TrustViewer, reason: string) {
  return viaApi<unknown>(() => {
    const { acc, why } = demoViewer(i, v, reason); acc.people = viewersOf(acc).filter((p) => p.email !== v.email); syncAccount(acc);
    wsLog("trust.viewer.revoked", `${acc.company}: ${v.email}; reason: ${why}`, "Policy");
  }, () => wsPost(`/ws/trust/accounts/${enc(TRUST.accounts[i]?.id ?? "")}/viewers/revoke`, { viewer: v.key, reason }));
}
/** BP-034: takes one document (by its name on the account) back from one viewer at once, with a reason. */
export function removeDocument(i: number, v: TrustViewer, name: string, reason: string) {
  return viaApi<unknown>(() => {
    const { acc, why } = demoViewer(i, v, reason); const people = viewersOf(acc); const p = people.find((x) => x.email === v.email)!;
    if (!p.access!.includes(name)) throw new SodError("This document is not shared with this viewer.");
    p.access = p.access!.filter((x) => x !== name); acc.people = people; syncAccount(acc);
    wsLog("trust.viewer.document_removed", `${acc.company}: ${v.email} no longer has ${name}; now: ${p.access.join(", ") || "no documents"}; reason: ${why}`, "Policy");
  }, () => wsPost(`/ws/trust/accounts/${enc(TRUST.accounts[i]?.id ?? "")}/viewers/documents/remove`, { viewer: v.key, resourceId: DATA.trust.find((t) => t.name === name)?.id, reason }));
}
function demoViewer(i: number, v: TrustViewer, reason: string) {
  gate("changing a viewer's Trust Center access"); const acc = TRUST.accounts[i]; const why = clampText(reason, 300);
  if (!acc || acc.status !== "Active" || !viewersOf(acc).some((p) => p.email === v.email)) throw new SodError("This viewer no longer has access.");
  if (why.length < 10) throw new SodError("Give a reason of at least 10 characters.");
  return { acc, why };
}
const syncAccount = (acc: (typeof TRUST.accounts)[number]) => { acc.viewers = acc.people!.map((p) => p.email); acc.access = [...new Set(acc.people!.flatMap((p) => p.access ?? []))]; };
export function blockDomain(d: string) {
  return viaApi(() => { gate("blocking a domain"); if (!TRUST.blocked.includes(d)) TRUST.blocked.push(d); return d; }, () => wsPost<string>("/ws/trust/blocked-domains", { domain: d }));
}
export function unblockDomain(d: string, reason = "") {
  return viaApi(() => { gate("unblocking a domain"); TRUST.blocked = TRUST.blocked.filter((x) => x !== d); return d; }, () => wsPost<string>(`/ws/trust/blocked-domains/${enc(d)}/delete`, { reason }));
}
/** Production (group 8b): the anonymous public page; turning it on is a request a second admin or owner approves. */
export const setPublicPage = (on: boolean) => wsPost<{ on: boolean; pending: boolean }>("/ws/trust/public-page", { enabled: on });
export function setChatbot(on: boolean) {
  return viaApi(() => { gate("changing the Trust Center chatbot"); TRUST.chatbot = on; return on; }, () => wsPost<boolean>("/ws/trust/chatbot", { enabled: on }));
}
/** Make private is immediate. Make public is a four-eyes approval (approver != editor/requester); the resource stays access-controlled until then. */
export function toggleVisibility(i: number) {
  return viaApi<{ name: string; access: string; pending: boolean }>(() => {
    gate("changing resource visibility");
    const t = DATA.trust[i]; if (!t) throw new SodError("Resource not found.");
    if (t.access === "Public") { t.access = "On request, NDA"; delete t.publishedAt; t.editedBy = getActor().name; return { name: t.name, access: t.access, pending: false }; }
    if (stillPending(t.publishPending)) throw new SodError("Publishing is already awaiting approval.");
    { const bad = publishBlock(!t.needsFile); if (bad) throw new SodError(bad); }
    assertDeciders(APPROVERS, [t.editedBy], NO_PUBLISH_APPROVER);
    const ap = requestApproval({ kind: "trust.publish", title: `Make "${clampText(t.name, 100)}" public`, subject: t.name, payload: { name: t.name }, needs: 1, approverRoles: APPROVERS, forbid: [t.editedBy].filter(Boolean) });
    t.publishPending = ap.id; return { name: t.name, access: t.access, pending: true };
  }, () => wsPost<{ name: string; access: string; pending: boolean }>(`/ws/trust/resources/${enc(DATA.trust[i]?.id ?? "")}/visibility`, {}));
}
/** Phase 3b (production): marks a document highly sensitive (view-only for outside people on the Regulated plan) or not. */
export const setSensitivity = (id: string, sensitive: boolean) => wsPost<{ name: string; sensitive: boolean }>(`/ws/trust/resources/${enc(id)}/sensitivity`, { sensitive });
/** A new document is listed as "On request, NDA" at once. It is made public once it has a file (toggleVisibility). */
export function publishResource(name: string, access = "On request, NDA") {
  return viaApi<{ name: string }>(() => {
    gate("publishing a Trust Center resource");
    if (access === "Public") throw new SodError(NEEDS_FILE);
    if (DATA.trust.some((t) => String(t.name).toLowerCase() === name.toLowerCase())) throw new SodError("A document with this name is already listed.");
    DATA.trust.push({ name, access: "On request, NDA", status: "Active", editedBy: getActor().name, at: today(), needsFile: true }); return { name };
  }, () => wsPost<{ name: string }>("/ws/trust/resources", { name, access }));
}
/** Public-side actions (a real API must authenticate/rate-limit these; they are anonymous in the prototype). */
export function askQuestion(q: string, domain: string) {
  return viaApi(() => {
    const ans = TRUST.chatbot ? botAnswer(q) : null;
    const reply = ans || noAnswerText({ documents: canAskDocs({ shown: TRUST.sections.documents, nda: DATA.trust.some((t) => isNdaDoc(t.access)), known: true, mail: false }), known: true });
    TRUST.chats.unshift({ at: today(), who: domain, q, a: reply });
    return { ans, reply };
  }, () => wsPost<{ ans: string | null; reply: string }>("/ws/trust/questions", { q }));
}
/** GAP-062: who subscribed to updates in the demonstration (persona names; production keeps the subscription on the server and sends it as
 *  `subscribed` on the member page). A document made public sends each of them an in-app notice while the page shows documents. */
const DEMO_SUBS = new Set<string>();
export function subscribeUpdates(email: string) {
  return viaApi(() => {
    const me = getActor().name; if (DEMO_SUBS.has(me)) throw new SodError("You are already subscribed.");
    DEMO_SUBS.add(me); return email;
  }, async () => { await wsPost("/ws/trust/subscriptions", {}); return email; });
}
/** GAP-062: a member stops their own subscription to updates (audited). */
export function unsubscribeUpdates() {
  return viaApi(() => {
    const me = getActor().name; if (!DEMO_SUBS.delete(me)) throw new SodError("You are not subscribed.");
    wsLog("trust.unsubscribed", me, "Policy"); return { ok: true };
  }, () => wsPost<{ ok: boolean }>("/ws/trust/subscriptions/cancel", {}));
}
/** Whether the person looking is subscribed to updates. */
export const isSubscribed = (serverSays: boolean | undefined) => (API_ON ? !!serverSays : DEMO_SUBS.has(getActor().name));
/** GAP-062: the in-app notice members who subscribed get when a document becomes public (demonstration; the server does the same). */
function tellSubscribers(name: string) {
  if (!TRUST.sections.documents) return;
  for (const who of DEMO_SUBS) notifyDemo(who, `The Trust Center published "${name.slice(0, 120)}". Open it to read the document.`, "/ws/trust");
  if (DEMO_SUBS.size) wsLog("trust.updates.members_told", `${name.slice(0, 120)}: ${DEMO_SUBS.size} member subscriber(s) told in the app`, "Policy");
}
/* Anonymous request-access: rate limited (per email and overall), reason stored clamped to 300 chars, enqueued for admins. The reply never reveals whether the
 * address is blocked or already queued (no enumeration). Limits follow docs/architecture/SPEC_BOARDS.md 9.G2 (sign-up style: 3 per hour per email). The real API must
 * rate limit by IP/device too, add bot protection and verify the email address before notifying anyone. */
export const REQUEST_RATE = { windowMs: 3600_000, perEmail: 3, overall: 30, maxQueue: 200 } as const;
export const REQUEST_ACCESS_COPY = "You can send up to 3 requests per hour from one email address. You are told when it is decided.";
const HITS = new Map<string, number[]>();
function rateOk(key: string, max: number, now: number): boolean { const arr = (HITS.get(key) || []).filter((t) => now - t < REQUEST_RATE.windowMs); HITS.set(key, arr); return arr.length < max; }
/** A request for documents under NDA, naming none (their names are not shown before they are granted); a reason is required, and in the
 *  demonstration (where the visitor is not signed in) who is asking (BP-038). */
export function requestAccess(email: string, reason: string, who: { name?: string; company?: string; relationship?: string } = {}) {
  return viaApi<{ queued: boolean }>(() => {
    const em = clampText(email, 254).toLowerCase(); if (!isEmail(em)) throw new SodError("Enter a valid email address.");
    const stated = statedIdentity(who); if ("error" in stated) throw new SodError(stated.error);
    const why = clampText(reason, 300); if (why.length < 10) throw new SodError("Give a reason of at least 10 characters.");
    const now = Date.now();
    if (!rateOk("e:" + em, REQUEST_RATE.perEmail, now) || !rateOk("all", REQUEST_RATE.overall, now)) throw new SodError("Too many requests. Please wait an hour before trying again.");
    HITS.get("e:" + em)!.push(now); HITS.get("all")!.push(now);
    if (TRUST.requests.length >= REQUEST_RATE.maxQueue || TRUST.requests.some((x) => x.who === em && x.resource === NDA_DOCS)) return { queued: false };
    const n = TRUST.requests.reduce((m, x) => Math.max(m, parseInt(String(x.id).replace(/\D/g, ""), 10) || 0), 0) + 1;
    const label = domainOf(em).split(".")[0] || "";
    TRUST.requests.unshift({ id: "TR-" + n, who: em, company: label ? label.charAt(0).toUpperCase() + label.slice(1, 80) : "—", resource: NDA_DOCS, resourceId: "", reason: why, at: today(), stated });
    return { queued: true };
  }, () => wsPost<{ queued: boolean }>("/ws/trust/access-requests", { reason }));
}

/** The document's file. A new file sends a public document back to on request until its publication is approved again. The demonstration
 *  keeps the file in this browser tab only. */
export function uploadResourceFile(i: number, file: File) {
  return viaApi<{ name: string }>(() => {
    gate("attaching a Trust Center document");
    const t = DATA.trust[i]; if (!t) throw new SodError("Resource not found.");
    if (stillPending(t.publishPending)) throw new SodError("Publishing is awaiting approval. Withdraw it before changing the file.");
    const wasPublic = t.access === "Public"; if (wasPublic) { t.access = "On request, NDA"; delete t.approvedBy; delete t.publishedAt; }
    t.file = { name: file.name }; t.local = file; t.editedBy = getActor().name; delete t.needsFile;
    wsLog("trust.resource.file", `${t.name}: ${file.name}${wasPublic ? "; back to on request until its publication is approved again" : ""}`, "Policy");
    return { name: file.name };
  }, () => wsUpload<{ name: string }>(`/ws/trust/resources/${enc(DATA.trust[i]?.id ?? "")}/file`, file));
}

/* ---- production only: the NDA, its records and the privacy link (server/ws/trust.ts) ---- */
/** Phase 3c: accepts the NDA version the person read (a newer one in force is refused, 409). */
export const acceptNda = (version: number) => wsPost<{ ok: boolean; /** BP-037: a copy of the terms was emailed to them */ copied?: boolean }>("/ws/trust/nda", { version });
/** BP-035: asks for a new version of the company's NDA (admins and owners); a different admin or owner approves it. */
export const publishNda = (text: string, again: boolean, starts: string) => wsPost<{ version: number; pending: boolean }>("/ws/trust/nda-terms", { text, again, starts });
/** BP-035: withdraws an approved version that has not started, with a reason; the wording in force stays. */
export const withdrawNda = (sha256: string, reason: string) => wsPost<{ version: number }>("/ws/trust/nda-terms/scheduled/withdraw", { sha256, reason });
/** BP-037: the lasting records of one account's NDA acceptances (admins and owners). */
export interface NdaRecordRow { id: string; email: string; name: string; org: string; version: number; sha256: string; at: string; until: string; ip: string; basis: string }
export const ndaRecords = (accountId: string) => apiFetch<{ records: NdaRecordRow[] }>(`/ws/trust/accounts/${enc(accountId)}/nda-records`);
/** BP-022: the company's own privacy notice link, or "" to remove it (company admins). */
export const setPrivacyLink = (url: string) => wsPost<{ url: string }>("/ws/trust/privacy-link", { url });
