/* Server-only. The Trust Center on the server (production programme group 4; inventory group 4, section 4). Admins and owners manage the
   documents, customer accounts, access requests, the domain blocklist and the chatbot; making a document public needs a second admin or
   owner who did not edit it (four-eyes `trust.publish`). Members who see the public page (the Viewer and Vendor roles, and admins previewing
   it) can read public documents, request access to the others, accept the NDA for their company's account, subscribe to updates and ask the
   chatbot. Deliberate differences from the demonstration, decided for production:
   - Documents are real files (the evidence store) served by the server itself (WS2: GET files/trust/<id>/<id>/<as>, server/files/): public
     ones to everyone who sees the page, the others only to viewers of an active account whose NDA is accepted and whose access covers the
     document.
   - Approving access never marks an NDA as signed: the account waits until a viewer accepts it. The approver is never the requester, and never
     the person who unblocked the requester's domain (so one person cannot unblock and approve). Revoking and unblocking need a reason.
   - The requester is the signed-in member (their own email), at most 3 requests an hour; questions to the chatbot at most 20 an hour.
   - The public page is built from the company's own records: its name, public library answers (the FAQ), sub-processors (approved vendors
     that process customer data), published documents, and control status by domain. Nothing is invented.
   - A new public document is listed "On request, NDA" until its publication is approved. Names are unique.
   - The anonymous public page (group 8b, server/trustpublic.ts) is off until an admin or owner asks to turn it on and a second one approves
     (four-eyes `trust.public-page`); turning it off is immediate. Visitors without an account verify their address by email before they
     request a document, accept the NDA or subscribe. A decision on a visitor's request is emailed to them.
   - What people outside the company see (security fix F1-02, lib/trustSections.ts): the company publishes each section (FAQ,
     sub-processors, updates, live control status, documents) or not; a hidden section is left out of what the server sends. Showing the live
     control status needs a second admin or owner (four-eyes `trust.section-controls`); every other change, and hiding it, is immediate.
     Documents under NDA are only counted, never named, until they are granted to the person looking. A request names no document under NDA
     ("Documents under NDA", with a reason); the approver chooses which ones to grant.
   - Accounts hold document ids (a rename never changes access) and their viewers as stable keys: the member's user id, or a keyed hash of a
     visitor's normalised address (the address is kept for display and email only). The NDA is accepted by each viewer for themselves.
     Records from before are brought up to date when read: names become ids (a name matching no document is dropped, and the drop audited),
     and an NDA accepted for the whole account counts for nobody until each viewer accepts it.
   - Granted documents are held per person (GAP-061): approving a request grants the chosen documents to the requester only; the account's
     `access` is only the union, for display. A viewer opens, and sees named, only the documents granted to them. Viewers already on an
     account when this rule came in keep what the account held then (recorded once, `trust.account.access.per_person`); nobody added
     later receives it.
   - A request from the public page states a full name, a company and a relationship (BP-038); the approver sees them beside the verified
     address, and they go with the viewer into the NDA record and the document stamp. Records from before show "Not given".
   - Every acceptance of the NDA is also its own record (kind trust-nda-acceptance, BP-037), never changed or removed by a person: revoking,
     expiry, a new approval or a new version leaves it as it was. Admins and owners read it on the account and export it (lib/exportDatasets.ts);
     the signer is emailed the terms they accepted. The retention purge deletes it at the end of its period (0049).
   - One viewer is revoked, or one document taken back from them, with a reason and at once (BP-034). Widening or extending stays a new request.
   - A new version of the NDA is a four-eyes request (`trust.nda`, BP-035): it starts when approved or on its start date, and says whether
     current viewers must accept again. Those who must are emailed when it takes effect (settleNda). An approved version that has not started
     yet is withdrawn by one admin or owner with a reason (the wording in force stays); a request that would replace it says so. */
import { createHash, createHmac } from "node:crypto";
import { DOMAIN_RE, isoDayOf, trustManageBlock, recordTitleBlock, vendorGateStands } from "@/lib/rulesWs";
import { canAskDocs, isNdaDoc, isTrustSection, NDA_DOCS, ndaStart, noAnswerText, NOT_GIVEN, privacyHref, privacyLink, NEEDS_FILE, publishBlock, recentUpdates, sectionLabel, sectionsOf, visibleDocs, type StatedIdentity, type TrustSection, type TrustSections } from "@/lib/trustSections";
import type { Deps } from "../types";
import { approvalsView, approversFor, assertApprovers, err, invalid, membersOf, missing, modAllowed, namesOf, ok, refuse, str, sweepApprovals, txt, wsRoute, governanceIn, type Member, type WsHelpers } from "./common";
import { settingOf, type Tier } from "@/lib/governance";
import { NO_PUBLISH_APPROVER } from "@/lib/requestPath";
import type { StampFor } from "../watermark";
const DAY_MS = 86_400_000;
import type { Company } from "../directory";
import type { Control } from "./assurance";
import { acceptUpload, uploadLimitMb, type ScanRecord } from "../upload";
import { uploadLimitBytes } from "@/lib/uploadPolicy";
import { pendingOf, registerFourEyes } from "./foureyes";
import type { Answer } from "./questionnaires";
import { isPublicAnswer } from "@/lib/answerLibrary";
import { WsRefused, type Actor, type Rec, type WsTx } from "./store";
import type { Vendor } from "./vendors";
import { mailConfigured, maskEmail, sendMail } from "../mail";
import { companyClosing, NOT_AVAILABLE } from "../closing";
import { fileCan, servedAs, type FileCan } from "@/lib/fileAccess";
import type { FileSurfaceDef } from "../files/routes";

export interface Resource { id: string; name: string; access: "Public" | "On request, NDA"; status: "Active"; /** phase 3b: highly sensitive (a pen-test report): view-only on the Regulated tier */ sensitive?: boolean; editedBy: string; editedById: string; approvedBy?: string; at: string; /** when it was last made public (ISO, UTC); missing while it is private and on one published before this was recorded */ publishedAt?: string; file?: { path: string; name: string; size: number; type: string; /** WS5 */ sha256?: string; scan?: ScanRecord } }
/** One viewer of an account: `key` is `u:<user id>` for a member or `e:<keyed hash of the address>` for a visitor; `email` is for display
 *  and email only. `nda`: when and by whom this viewer accepted the NDA. */
export interface Person { key: string; email: string; nda?: NdaAcceptance; /** GAP-061: the document ids granted to this person */ access?: string[];
  /** Phase 3a: when this person's grant ends (UTC ms; trust.grantDays from the latest approval). Missing on a grant from before: no end until
   *  the scheduler (job 19) gives it one. */ until?: number; /** the warning email was sent for this `until` */ warnedFor?: number; /** when their access ended, while the email that says so waits for a later run (server/expiryJobs.ts MAILS_MAX) */ endUntold?: number;
  /** BP-038: what the person said about themselves in the approved request (missing on one from before). */ stated?: StatedIdentity;
  /** BP-035: the NDA version they were emailed about, to accept again */ ndaTold?: number }
/** Phase 3b: the file types a Regulated company's Trust Center documents may be (each is stamped when served). */
export const STAMPABLE_EXT = ["pdf", "png", "jpg", "jpeg"];
export const STAMPABLE_ONLY = "On the Regulated plan, Trust Center documents are PDF files or pictures, so every copy can be stamped for the person who opens it. Save it as a PDF and upload it again.";
/** Phase 3b (review section 13.6): the most downloads of one document under NDA per person and grant. */
export const DOWNLOAD_CAP = 5;
/** How a document under NDA is served to a person outside the company: stamped for them, at most DOWNLOAD_CAP downloads per grant (its end
 *  date names the grant); on the Regulated tier only a PDF or picture is served, and a highly sensitive document is view-only. */
export function trustStamp(x: Pick<Resource, "id" | "sensitive">, p: Person, who: StampFor, tier: Tier | undefined) {
  const key = `dl-${createHash("sha256").update(`${p.key}|${x.id}|${p.until ?? 0}`).digest("hex").slice(0, 40)}`;
  return { for: who, cap: { key, max: DOWNLOAD_CAP }, viewOnly: viewOnly(x, tier), stampedOnly: tier === "regulated" };
}
/** A highly sensitive document under NDA on the Regulated tier is viewed, never downloaded. */
const viewOnly = (x: Pick<Resource, "sensitive">, tier: Tier | undefined) => tier === "regulated" && !!x.sensitive;
/** Who a visitor's copy is stamped for: the verified address with the name and company they stated (marked as stated), or, on a grant from
 *  before BP-038, the account's label. */
export const visitorStamp = (m: { acct: Pick<Account, "company">; person: Person }, email: string): StampFor => {
  const x = m.person.stated; return x?.name || x?.org ? { name: x.name ?? "", email, org: x.org ?? "", stated: true } : { name: "", email, org: m.acct.company };
};
/** The document ids granted to this viewer (GAP-061: per person, never the account's). */
export const personAccess = (p: Person | undefined | null): string[] => (Array.isArray(p?.access) ? p!.access : []);
/** What this viewer may open now: nothing once their grant has ended (phase 3a), even before the scheduler clears it. */
export const liveAccess = (p: Person | undefined | null, now: number): string[] => (p?.until !== undefined && p.until <= now ? [] : personAccess(p));
/** `access` holds document ids: the union of what its people were granted (display only, GAP-061); `viewers` the addresses (display).
 *  `nda`/`ndaBy` are from before F1-02 and open nothing any more. */
export interface Account { id: string; company: string; domain: string; nda: string; ndaBy?: string; viewers: string[]; people?: Person[]; access: string[]; status: "Active" | "Revoked"; revokeReason?: string }
/** `resourceId` "" with `resource` "Documents under NDA": a request that names no document; `granted`: the document ids the approver chose. */
export interface TrustRequest { id: string; who: string; whoId: string; company: string; resource: string; resourceId: string; reason: string; at: string; atMs: number; status: "Pending" | "Approved" | "Denied"; by?: string; byId?: string; note?: string; decidedAt?: string; granted?: string[];
  /** BP-038: the full name, company and relationship the requester stated (public page); missing on a request from before; a member's has their account's name */ stated?: StatedIdentity }
/** Phase 3c (review section 13.7): one version of the company's NDA. Version 0 is Selvara's standard wording, in force until the company
 *  publishes its own. Each version is kept (the record of what each person accepted). */
export interface NdaVersion { version: number; text: string; sha256: string; at: string; atMs: number; by: string; byId: string;
  /** BP-035: who approved it (missing on a version from before, published by one person). */ approvedBy?: string;
  /** BP-035: current viewers need not accept this version: an acceptance of the version before it still opens documents until it lapses.
   *  Missing: everyone accepts again. */ keep?: boolean }
/** BP-035: an approved version that waits for its start date; `approvedById`: told when it is withdrawn or replaced. */
export type NdaNext = NdaVersion & { startsMs: number; approvedById?: string };
/** The version in force, and the oldest version whose acceptance still opens documents (`since`). */
export type NdaInForce = NdaVersion & { since: number };
/** One person's acceptance: the version and the SHA-256 of the wording they accepted, and when it lapses (trust.ndaMonths). An acceptance
 *  from before phase 3c has neither: it is of version 0 and lapses 12 months after its day. */
export interface NdaAcceptance { at: string; by: string; version?: number; sha256?: string; atMs?: number; until?: number }
export const STANDARD_NDA = [
  "Mutual non-disclosure terms for documents shared on this Trust Center.",
  "1. The documents shared with you are confidential information of the company that shares them. You use them only to assess its security and compliance for a business relationship with it.",
  "2. You do not share them outside your organisation, and inside it only with people who need them for that purpose and are bound by terms at least as strict.",
  "3. You do not remove or alter the marking on any copy. Each copy names the person it was given to.",
  "4. You delete or destroy your copies when the company asks, or when your access ends, unless the law requires you to keep them.",
  "5. These terms do not cover information that is public, that you already had lawfully, or that you must disclose by law (in which case you tell the company first where the law allows).",
  "6. These terms last for three years from your acceptance. Your access to the documents lasts only as long as the company grants it.",
].join("\n\n");
export const NDA_TEXT_MIN = 200, NDA_TEXT_MAX = 20_000, NDA_VERSIONS_MAX = 100;
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const STANDARD: NdaVersion = { version: 0, text: STANDARD_NDA, sha256: sha(STANDARD_NDA), at: "", atMs: 0, by: "Selvara", byId: "" };
/** The approved version that waits, or whose start is not recorded yet. A server from before BP-035 (after a rollback) publishes without
 *  looking at it, so its number can be taken by then: it gets the next free one, and everyone accepts it again, because its approver never
 *  saw the wording published in between. */
function ndaNextOf(s: Pick<Settings, "nda" | "ndaNext">): NdaNext | undefined {
  const n = s.ndaNext; const top = Math.max(0, ...(Array.isArray(s.nda) ? s.nda : []).map((v) => v.version));
  return !n || n.version > top ? n : { ...n, version: top + 1, keep: undefined };
}
/** The company's versions that have taken effect by `now`, oldest first: an approved version whose start date has come counts from that
 *  moment, even before settleNda has moved it. */
const ndaVersions = (s: Pick<Settings, "nda" | "ndaNext">, now: number): NdaVersion[] => { const next = ndaNextOf(s); return [...(Array.isArray(s.nda) ? s.nda : []), ...(next && next.startsMs <= now ? [next] : [])]; };
/** The NDA in force: the company's latest version that has started, else the standard wording. */
export function ndaCurrent(s: Pick<Settings, "nda" | "ndaNext">, now: number): NdaInForce {
  const all = ndaVersions(s, now); if (!all.length) return { ...STANDARD, since: 0 };
  let i = all.length - 1; while (i >= 0 && all[i].keep === true) i--;
  return { ...all[all.length - 1], since: i >= 0 ? all[i].version : 0 };
}
export type NdaState = "accepted" | "pending" | "expired" | "new-version";
const LEGACY_NDA_MS = 365 * DAY_MS;
type InForce = Pick<NdaInForce, "version" | "since" | "sha256">;
/** Whether this person's acceptance opens documents now: of the version in force (or an earlier one it keeps valid) and not lapsed. Deny by
 *  default. */
export function ndaState(p: Person | undefined | null, cur: InForce, now: number): NdaState {
  const n = p?.nda; if (!n) return "pending";
  const v = n.version ?? 0; if (!(v >= cur.since && v <= cur.version)) return "new-version";
  if (v === cur.version && n.sha256 && n.sha256 !== cur.sha256) return "new-version"; // the same number, but other wording
  const until = n.until ?? (Date.parse(n.at) + LEGACY_NDA_MS || 0);
  return until > now ? "accepted" : "expired";
}
export const ndaOk = (p: Person | undefined | null, cur: InForce, now: number) => ndaState(p, cur, now) === "accepted";
/** How the NDA reads for a person: "Accepted ..." only when it opens documents (callers test that prefix). */
export function ndaLabel(p: Person | undefined | null, cur: InForce, now: number): string {
  const st = ndaState(p, cur, now); const n = p?.nda;
  if (st === "accepted") return `Accepted ${n!.at} (version ${n!.version ?? 0}${n!.until ? `, until ${isoDayOf(n!.until)}` : ""})`;
  return st === "expired" ? "Expired, to accept again" : st === "new-version" ? "New version, to accept again" : "Pending";
}
/** When an acceptance made at `now` lapses: `months` calendar months later (trust.ndaMonths). */
export function ndaUntil(now: number, months: number): number { const x = new Date(now); x.setUTCMonth(x.getUTCMonth() + months); return x.getTime(); }
/** Records this person's acceptance of the version in force. `version` is the version they read: a different one is refused (409), so
 *  nobody accepts wording they were not shown. A valid acceptance of the same version is refused too. */
export function acceptNda(p: Person, cur: NdaInForce, version: unknown, now: number, months: number, by: string): { refused?: string; status?: number } {
  if (Number(version) !== cur.version || !Number.isInteger(Number(version))) return { refused: "The NDA changed since you opened the page. Read the current version, then accept it.", status: 409 };
  if (ndaOk(p, cur, now)) return { refused: "You already accepted the NDA.", status: 400 };
  p.nda = { at: isoDayOf(now), by, version: cur.version, sha256: cur.sha256, atMs: now, until: ndaUntil(now, months) };
  return {};
}
/** BP-037: one acceptance of the NDA, kept as its own record. Written once and never changed: the store and the database refuse it
 *  (store.ts APPEND_ONLY, 0049). `account`: the account's label; `name`, `org`: as stated ("" when they were never asked). */
export interface NdaRecord { id: string; accountId: string; account: string; who: "member" | "visitor"; userId: string; email: string; name: string; org: string; version: number; sha256: string; at: string; atMs: number; until: number; ip: string; basis: string }
export const NDA_RECORD = "trust-nda-acceptance";
const BASIS = { member: "Signed in to Selvara as a member", visitor: "Email address confirmed with a one-time code" };
/** Writes the lasting record of an acceptance that acceptNda just made. */
export async function recordNda(t: WsTx, m: { acct: Account; person: Person }, cur: NdaInForce, who: { email: string; name: string; userId?: string }): Promise<NdaRecord> {
  const id = `NA-${await t.next(NDA_RECORD, 0)}`; const how = who.userId ? "member" : "visitor";
  const rec: NdaRecord = { id, accountId: m.acct.id, account: m.acct.company, who: how, userId: who.userId ?? "", email: who.email, name: who.name, org: m.person.stated?.org ?? "",
    version: cur.version, sha256: cur.sha256, at: new Date(t.now).toISOString(), atMs: t.now, until: m.person.nda!.until!, ip: t.actor.ip ?? "", basis: BASIS[how] };
  await t.insert(NDA_RECORD, id, rec); return rec;
}
/** The signer's copy of the terms they accepted (after the acceptance committed); false when it could not be sent. */
export const sendNdaCopy = async (d: Deps, company: string, rec: NdaRecord, text: string, log: { tenantId: string; actor: string; ip: string }) =>
  (await sendMail(d, rec.email, { t: "trust-nda-copy", company, version: rec.version, at: rec.at, sha256: rec.sha256, ref: rec.id, until: isoDayOf(rec.until), text }, log)).sent;
export interface Settings { /** phase 3c: the company's NDA versions, oldest first */ nda?: NdaVersion[];
  /** BP-035: an approved version that starts later (an earlier server reads only `nda`, so it never starts one early) */ ndaNext?: NdaNext;
  /** BP-035: viewers still have to be emailed about the version in force (settleNda) */ ndaTell?: boolean;
  /** BP-022: the company's own privacy notice (https), shown beside the request form */ privacyUrl?: string; chatbot: boolean; blocked: { domain: string; by: string; at: string }[]; unblocked: Record<string, string>; publicPage?: { on: boolean; name: string; ref: string; since: string; by: string }; sections?: Partial<TrustSections> }
export interface Chat { id: string; at: string; atMs: number; who: string; whoId: string; q: string; a: string; answered: boolean }
export const TRUST_KINDS = ["trust.publish", "trust.public-page", "trust.section-controls", "trust.nda"];
export const domainOf = (email: string) => String(email).trim().toLowerCase().split("@").pop() || "";
export const labelOf = (email: string) => { const l = domainOf(email).split(".")[0] || ""; return l ? l.charAt(0).toUpperCase() + l.slice(1, 80) : "—"; };

export async function settings(t: WsTx): Promise<Rec<Settings>> {
  const s = await t.get<Settings>("trust-settings", "settings");
  if (s) return s;
  const fresh: Settings = { chatbot: true, blocked: [], unblocked: {} }; await t.insert("trust-settings", "settings", fresh);
  return (await t.get<Settings>("trust-settings", "settings"))!;
}
/** BP-039: the library answers visitors may read, in the FAQ and through the chatbot: public ones only, and none while the FAQ section is hidden. */
export const publicAnswers = async (t: WsTx, s: Settings): Promise<{ q: string; a: string }[]> =>
  (sectionsOf(s.sections).faq ? (await t.list<Answer>("answer")).map((x) => x.data).filter(isPublicAnswer).map((x) => ({ q: x.q, a: x.a })) : []);
/** Best keyword overlap with the public answers (the same matching as the demonstration); null when nothing scores. */
export function botAnswer(q: string, pool: { q: string; a: string }[]): string | null {
  const ql = q.toLowerCase(); let best: string | null = null; let bestScore = 0;
  for (const a of pool) { const score = a.q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && ql.includes(w)).length; if (score > bestScore) { bestScore = score; best = a.a; } }
  return bestScore >= 1 ? best : null;
}
/** The public page's change history and viewer activity (Activity & history tab). */
async function history(t: WsTx, change: string) { const id = `TH-${await t.next("trust-history", 0)}`; await t.insert("trust-history", id, { at: isoDayOf(t.now), who: t.actor.name, change: change.slice(0, 300) }); }
export async function activity(t: WsTx, what: string) { const id = `TV-${await t.next("trust-activity", 0)}`; await t.insert("trust-activity", id, { at: isoDayOf(t.now), who: t.actor.name, what: what.slice(0, 300) }); }
/** The blocklist entries a requester's address falls under (its domain or a parent domain). */
export const blockedBy = (email: string, domains: string[]) => { const dom = domainOf(email); return domains.filter((b) => dom === b || dom.endsWith("." + b)); };
async function emailOf(d: Deps, id: string) { return (await d.store.profileById(id))?.email?.toLowerCase() ?? ""; }

/* ----- viewers, accounts and what outsiders see (F1-02) ----- */
export const memberKey = (userId: string) => `u:${userId}`;
/** A visitor's stable key: a keyed hash of the normalised address, so the address itself is never the reference. */
export const visitorKey = (d: Deps, email: string) => `e:${createHmac("sha256", d.secret).update(`trust-viewer|${String(email).trim().toLowerCase()}`).digest("hex").slice(0, 40)}`;
/** An address from a record made before F1-02: the member it belongs to, when one of this company's members has it, else a visitor. Read
 *  for the acting person (`a`), inside whose unit of work it runs: the membership read joins it (connGuard.ts). */
async function legacyKey(d: Deps, a: Actor, email: string) {
  const p = await d.store.profileByEmail(String(email).trim().toLowerCase()).catch(() => null);
  return p && (await d.dir.membership(a.tenantId, p.id, a.id)) ? memberKey(p.id) : visitorKey(d, email);
}
/** The company's accounts, with records from before F1-02 brought up to date and saved: document names in `access` become ids (by the
 *  current name; a name that matches no document is dropped and the drop written to the log), and viewers become people with stable keys
 *  and no NDA accepted yet (an NDA accepted for the whole account counts for nobody). Paging: every account, a batch at a time (never the
 *  oldest 5,000 of a list, which left a viewer's account past them unfound); more than the scan's maximum is refused (WsTooLarge). */
export async function accountsOf(d: Deps, t: WsTx): Promise<Rec<Account>[]> {
  const recs: Rec<Account>[] = []; await t.scan<Account>("trust-account", {}, (b) => { recs.push(...b); }, { batch: 1000 }); if (!recs.length) return recs;
  const docs = (await t.list<Resource>("trust-resource")).map((x) => x.data); const ids = new Set(docs.map((x) => x.id));
  for (const rec of recs) {
    const a = rec.data; let changed = false; const access: string[] = [];
    for (const v of Array.isArray(a.access) ? a.access.map(String) : []) {
      const id = ids.has(v) ? v : (docs.find((x) => x.name === v) ?? docs.find((x) => x.name.toLowerCase() === v.toLowerCase()))?.id;
      if (id !== v) changed = true;
      if (!id) { await t.audit("trust.account.access.dropped", `${a.company}: "${v.slice(0, 160)}" matches no document, access removed`, "Policy", true); continue; }
      if (!access.includes(id)) access.push(id);
    }
    if (!Array.isArray(a.access)) changed = true;
    if (!Array.isArray(a.people)) {
      a.people = []; for (const em of a.viewers ?? []) { const key = await legacyKey(d, t.actor, em); if (!a.people.some((p) => p.key === key)) a.people.push({ key, email: em }); }
      changed = true;
    }
    // GAP-061: grants are held per person. A viewer from before keeps what the account held then; nobody added later gets it.
    const legacy = a.people.filter((p) => !Array.isArray(p.access));
    for (const p of legacy) p.access = a.status === "Active" ? [...access] : [];
    if (legacy.length) { changed = true; await t.audit("trust.account.access.per_person", `${a.company}: ${legacy.length} viewer(s) keep the ${a.status === "Active" ? access.length : 0} document(s) the account held; later viewers get only what is granted to them`, "Policy", true); }
    for (const p of a.people) { const own = personAccess(p).filter((id) => ids.has(id)); if (own.length !== personAccess(p).length) { p.access = own; changed = true; } }
    if (changed) { a.access = [...new Set(a.people.flatMap(personAccess))]; a.viewers = a.people.map((p) => p.email); await t.update("trust-account", rec.id, a, rec.version); rec.version += 1; }
  }
  return recs;
}
/** The active account `key` is a viewer of, and that viewer. */
export function accountFor(accs: Rec<Account>[], key: string | null) {
  if (!key) return null;
  for (const rec of accs) { const p = rec.data.status === "Active" ? rec.data.people?.find((x) => x.key === key) : undefined; if (p) return { rec, acct: rec.data, person: p }; }
  return null;
}
export interface PageView {
  chatbot: boolean; faq?: { q: string; a: string }[]; subprocessors?: { name: string; purpose: string }[]; updates?: { at: string; title: string }[]; controls?: [string, string][];
  documents?: { id: string; name: string; access: string; file: boolean; open: boolean; /** what they get when they open it: its type and what they may do, never the file's own name */ type?: string; can?: FileCan }[]; ndaCount?: number;
}
/** What a person outside the company sees: only the published sections (a hidden one is not in the result at all), public documents, and
 *  documents under NDA by name only once granted to this viewer (`key`; null for anyone not on an account, and for an admin's preview).
 *  `tier`: the company's plan tier, which decides how a document under NDA is served. */
export async function pageView(d: Deps, t: WsTx, key: string | null, tier: Tier | undefined) {
  const s = (await settings(t)).data; const sec = sectionsOf(s.sections);
  const docs = (await t.list<Resource>("trust-resource")).map((x) => x.data);
  const mine = key ? accountFor(await accountsOf(d, t), key) : null; const granted = new Set(liveAccess(mine?.person, t.now)); // GAP-061: this viewer's own; phase 3a: until it ends
  const cur = ndaCurrent(s, t.now); const ndaIn = ndaOk(mine?.person, cur, t.now); // phase 3c: of the version in force, not lapsed
  const view: PageView = { chatbot: s.chatbot };
  if (sec.faq) view.faq = await publicAnswers(t, s);
  if (sec.subprocessors) view.subprocessors = (await t.list<Vendor>("vendor")).map((x) => x.data).filter((v) => v.data && vendorGateStands(v)).map((v) => ({ name: v.name, purpose: v.cat }));
  // the updates name documents, so there are none while the Documents section is hidden
  if (sec.updates) view.updates = sec.documents ? recentUpdates(docs) : [];
  if (sec.controls) {
    const byDomain = new Map<string, { n: number; pass: number }>();
    for (const c of (await t.list<Control>("control")).map((x) => x.data).filter((x) => !x.archived)) { const k = byDomain.get(c.domain) ?? { n: 0, pass: 0 }; k.n++; if (c.status === "Pass") k.pass++; byDomain.set(c.domain, k); }
    view.controls = [...byDomain.entries()].map(([k, v]) => [k, v.pass === v.n ? "Pass" : "In review"]);
  }
  if (sec.documents) {
    const v = visibleDocs(docs, (x) => granted.has(x.id));
    view.documents = v.listed.map((x) => {
      const nda = isNdaDoc(x.access); const open = !nda || ndaIn;
      return { id: x.id, name: x.name, access: x.access, file: !!x.file, open, ...(open && x.file ? servedAs(x.file.name, nda ? { stamped: true, viewOnly: viewOnly(x, tier), stampedOnly: tier === "regulated" } : {}) : {}) };
    });
    view.ndaCount = v.ndaHidden;
  }
  const nameOf = (id: string) => docs.find((x) => x.id === id)?.name ?? "";
  /** A request as its requester sees it: a document under NDA is named only once it is granted to them. */
  const requestLabel = (q: TrustRequest) => {
    const doc = q.resourceId ? docs.find((x) => x.id === q.resourceId) : undefined;
    const names = (q.granted ?? []).filter((id) => granted.has(id)).map(nameOf).filter(Boolean);
    if (names.length) return `${NDA_DOCS}: ${names.join(", ")}`;
    return doc && (!isNdaDoc(doc.access) || granted.has(doc.id)) ? doc.name : NDA_DOCS;
  };
  // phase 3c: the wording a viewer accepts (shown with its version, so an acceptance names what was read)
  const nda = { version: cur.version, text: cur.text, state: ndaState(mine?.person, cur, t.now), label: ndaLabel(mine?.person, cur, t.now) };
  return { view, privacyUrl: privacyHref(s.privacyUrl), sections: sec, mine, granted: [...granted].map(nameOf).filter(Boolean), requestLabel, docs, nda };
}
/** The day this viewer's documents under NDA end, while they hold any (nothing for a grant from before it had an end). */
export const untilOf = (pv: { mine: { person: Person } | null; granted: string[] }): { until?: string } => (pv.mine?.person.until !== undefined && pv.granted.length ? { until: isoDayOf(pv.mine.person.until) } : {});
/** Whether any document under NDA is listed (it can be asked for). */
export const hasNdaDocs = async (t: WsTx) => (await t.list<Resource>("trust-resource")).some((x) => isNdaDoc(x.data.access));
/** Which documents an approval grants: those the approver chose (each must be a document under NDA), or the one an older request named. */
async function grantOf(t: WsTx, q: TrustRequest, chosen: unknown): Promise<{ ids: string[]; names: string[] }> {
  const docs = (await t.list<Resource>("trust-resource")).map((x) => x.data);
  const ask = Array.isArray(chosen) ? chosen.slice(0, 50).map((x) => str(x, 20)) : q.resourceId ? [q.resourceId] : [];
  const out = [...new Set(ask)].map((id) => docs.find((x) => x.id === id && isNdaDoc(x.access)) ?? invalid("Choose documents under NDA from the list."));
  if (!out.length) invalid("Select at least one document under NDA to grant.");
  return { ids: out.map((x) => x.id), names: out.map((x) => x.name) };
}

registerFourEyes("trust.publish", { mod: "trust", apply: async (_d, t, a, by) => {
  const rec = (await t.get<Resource>("trust-resource", String(a.payload.resourceId))) ?? missing("Resource");
  // whoever changed the document after the request was raised can never approve its publication
  if (rec.data.editedById === t.actor.id) refuse("Segregation of duties: you edited this document, so a different admin or owner must approve publishing it.");
  const noFile = publishBlock(!!rec.data.file); if (noFile) refuse(`${noFile} Reject or withdraw this request, so the file can be attached.`);
  rec.data.access = "Public"; rec.data.approvedBy = by; rec.data.publishedAt = new Date(t.now).toISOString(); await t.update("trust-resource", rec.id, rec.data, rec.version);
  await history(t, `${rec.data.name} made public (approved by ${by})`);
  await t.audit("trust.visibility.changed", `${rec.data.name} → Public (approved by ${by}; requested by ${a.requestedByName})`, "Policy");
  await tellMembers(t, rec.data.name);
} });
/** GAP-062: members who subscribed to updates in the workspace (Viewer and Vendor roles, who see the page there) get an in-app notice when a
 *  document becomes public, while the page shows documents (visitors on the public page are emailed instead: server/trustpublic.ts). The
 *  members' subscriptions are read a batch at a time; the number told is audited (never who). */
/** A member's subscription: `m-<id>`, or (made on v0.7.0 or earlier) the id alone. One that ended keeps its record without the member's id,
 *  because the id of a removed record can never be used again and the member may subscribe again. */
const memberSubId = (userId: string) => `m-${userId}`;
async function memberSubs(t: WsTx, userId: string) { return (await t.getMany<{ userId?: string }>("trust-sub", [memberSubId(userId), userId])).filter((x) => x.data.userId); }
async function tellMembers(t: WsTx, name: string) {
  if (!sectionsOf((await settings(t)).data.sections).documents) return;
  let n = 0;
  await t.scan<{ userId: string }>("trust-sub", { userId: { gt: "" } }, async (b) => {
    for (const x of b) { await t.notify(x.data.userId, `The Trust Center published "${name.slice(0, 120)}". Open it to read the document.`, "/ws/trust"); n++; }
    return true;
  }, { batch: 100 });
  if (n) await t.audit("trust.updates.members_told", `${name.slice(0, 120)}: ${n} member subscriber(s) told in the app`, "Policy", true);
}
registerFourEyes("trust.public-page", { mod: "trust", apply: async (_d, t, a, by) => {
  const rec = await settings(t); const p = a.payload as { name: string; ref: string };
  rec.data.publicPage = { on: true, name: String(p.name), ref: String(p.ref), since: isoDayOf(t.now), by }; await t.update("trust-settings", rec.id, rec.data, rec.version);
  await history(t, `Public page turned on (approved by ${by})`);
  await t.audit("trust.public_page.enabled", `/trust/${p.ref} (approved by ${by}; requested by ${a.requestedByName})`, "Policy");
} });
registerFourEyes("trust.section-controls", { mod: "trust", apply: async (_d, t, a, by) => {
  const rec = await settings(t); rec.data.sections = { ...sectionsOf(rec.data.sections), controls: true }; await t.update("trust-settings", rec.id, rec.data, rec.version);
  await history(t, `${sectionLabel("controls")} shown to visitors (approved by ${by})`);
  await t.audit("trust.section.changed", `${sectionLabel("controls")} → shown (approved by ${by}; requested by ${a.requestedByName})`, "Policy");
} });

/* ----- a new version of the NDA (BP-035) ----- */
const NDA_KIND = "trust.nda";
/** What a request for new wording carries: `base` is the version it was written against; `starts` the day it starts, or null (on approval);
 *  `replaces` the approved version that was waiting to start when it was asked for, which its approval discards. */
interface NdaAsk { base: number; text: string; sha256: string; again: boolean; starts: string | null; replaces: { starts: string; sha256: string } | null }
const waiting = (n: NdaNext | undefined): NdaAsk["replaces"] => (n ? { starts: isoDayOf(n.startsMs), sha256: n.sha256 } : null);
/** Tells whoever asked for and whoever approved a version that it will not start (never the person who just did it). */
const tellNdaDropped = async (t: WsTx, n: NdaNext, how: string) => {
  for (const id of new Set([n.byId, n.approvedById ?? ""])) if (id && id !== t.actor.id) await t.notify(id, `The NDA version that was to start on ${isoDayOf(n.startsMs)} was ${how} by ${t.actor.name}. It will not start.`, "/ws/trust");
};
/** Moves an approved version whose start date has come into the list of versions, once. The caller's `rec` follows. */
async function startNda(t: WsTx, rec: Rec<Settings>) {
  const s = rec.data; const next = ndaNextOf(s); if (!next || next.startsMs > t.now) return;
  const { startsMs, ...v } = next; const was = s.ndaNext!.version; const prev = (s.nda ?? []).at(-1)?.version ?? 0;
  s.nda = [...(s.nda ?? []), { ...v, at: isoDayOf(startsMs), atMs: startsMs }]; delete s.ndaNext; if (!v.keep) s.ndaTell = true;
  await t.update("trust-settings", rec.id, s, rec.version); rec.version += 1;
  await t.audit("trust.nda.version.published", `version ${v.version} (sha256 ${v.sha256.slice(0, 16)}) started on ${isoDayOf(startsMs)}, approved by ${v.approvedBy}${was === v.version ? "" : `; approved as version ${was}, a number another version has taken since`}; ${ndaEffect(v, prev)}`, "Policy", true);
  await history(t, `NDA version ${v.version} published`);
}
const ndaEffect = (v: Pick<NdaVersion, "keep">, prev: number) => (v.keep ? `acceptances of version ${prev} stay valid until they lapse` : `acceptances of version ${prev} no longer open documents`);
registerFourEyes(NDA_KIND, { mod: "trust", apply: async (_d, t, a, by) => {
  const rec = await settings(t); await startNda(t, rec);
  const s = rec.data; const cur = ndaCurrent(s, t.now); const p = a.payload as unknown as NdaAsk;
  if (cur.version !== p.base || sha(p.text) !== p.sha256) refuse("The NDA changed after this request was raised. Reject this request and ask for the new wording again.");
  const was = waiting(s.ndaNext), told = p.replaces ?? null;
  if (was?.sha256 !== told?.sha256 || was?.starts !== told?.starts) refuse("The version waiting to start changed after this request was raised. Reject this request and ask for the new wording again.");
  const v: NdaVersion = { version: cur.version + 1, text: p.text, sha256: p.sha256, at: isoDayOf(t.now), atMs: t.now, by: a.requestedByName, byId: a.requestedBy, approvedBy: by, ...(p.again === false ? { keep: true } : {}) };
  const startsMs = p.starts ? Date.parse(`${p.starts}T00:00:00Z`) : 0; const later = startsMs > t.now;
  const note = `version ${v.version} (sha256 ${v.sha256.slice(0, 16)}), requested by ${a.requestedByName}, approved by ${by}`;
  const replaced = was ? `; replaces the approved version that was to start on ${was.starts} (sha256 ${was.sha256.slice(0, 16)})` : "";
  if (s.ndaNext) await tellNdaDropped(t, s.ndaNext, "replaced");
  if (later) s.ndaNext = { ...v, startsMs, approvedById: t.actor.id }; else { delete s.ndaNext; s.nda = [...(s.nda ?? []), v]; if (!v.keep) s.ndaTell = true; }
  await t.update("trust-settings", rec.id, s, rec.version);
  await t.audit(later ? "trust.nda.version.scheduled" : "trust.nda.version.published", `${note}${later ? `, starts on ${p.starts}` : ""}; ${ndaEffect(v, cur.version)}${replaced}`, "Policy");
  await history(t, later ? `NDA version ${v.version} approved, starts on ${p.starts}` : `NDA version ${v.version} published`);
  return later ? undefined : () => settleNda(_d, t.actor.tenantId);
} });
/** Which viewers can be told something: a visitor, or an active member whose role opens the Trust Center, never the person who acts (`me`).
 *  Read before the unit of work (connGuard.ts). */
async function reachable(d: Deps, tenantId: string, me = "") {
  const here = new Set((await d.dir.members(tenantId, me, "Active")).filter((m) => modAllowed(m.role, "trust")).map((m) => memberKey(m.userId)));
  return (p: Person) => p.key !== memberKey(me) && (!p.key.startsWith("u:") || here.has(p.key));
}
/** Viewers told in one unit of work, and how long one call goes on (the next admin visit or the daily job continues; the job passes less). */
const NDA_TELL_BATCH = 50, NDA_TELL_MS = 10_000;
export const ndaUnsettled = (s: Pick<Settings, "ndaNext" | "ndaTell">, now: number) => !!s.ndaTell || (!!s.ndaNext && s.ndaNext.startsMs <= now);
/** Starts an approved version whose day has come, and emails the viewers who must accept it again: those with documents now whose acceptance
 *  it ended (a member only while they are active and their role opens the Trust Center), each once per version. Each viewer is marked in the unit of work before their email leaves, so nobody is told twice. */
export async function settleNda(d: Deps, tenantId: string, ms = NDA_TELL_MS, batch = NDA_TELL_BATCH) {
  const start = Date.now(); const sys: Actor = { id: "", name: "System", role: "viewer", tenantId, ip: "system" };
  let reach: ((p: Person) => boolean) | null = null;
  for (;;) {
    if (!(await d.ws.tx({ ...sys }, d.now(), async (t) => { const rec = await t.get<Settings>("trust-settings", "settings"); return !!rec && ndaUnsettled(rec.data, t.now); }))) return;
    const may = (reach ??= await reachable(d, tenantId)); // read only when there is something to tell, before the unit of work (connGuard.ts)
    const out = await d.ws.tx({ ...sys }, d.now(), async (t) => {
      const rec = await t.get<Settings>("trust-settings", "settings"); if (!rec || !ndaUnsettled(rec.data, t.now)) return null;
      await startNda(t, rec); if (!rec.data.ndaTell) return null;
      const cur = ndaCurrent(rec.data, t.now); const to: { email: string; key: string }[] = [];
      const accs: Rec<Account>[] = []; await t.scan<Account>("trust-account", {}, (b) => { accs.push(...b.filter((x) => x.data.status === "Active" && Array.isArray(x.data.people))); }, { batch: 1000 });
      for (const acc of accs) {
        if (to.length >= batch) break; let changed = false;
        for (const p of acc.data.people!) if (may(p) && liveAccess(p, t.now).length && p.ndaTold !== cur.version && ndaState(p, cur, t.now) === "new-version") { p.ndaTold = cur.version; changed = true; to.push({ email: p.email, key: p.key }); }
        if (changed) await t.update("trust-account", acc.id, acc.data, acc.version);
      }
      if (to.length < batch) { delete rec.data.ndaTell; await t.update("trust-settings", rec.id, rec.data, rec.version); }
      for (const p of to) if (p.key.startsWith("u:")) await t.notify(p.key.slice(2), `The Trust Center's NDA has a new version (${cur.version}). Read and accept it to keep opening your documents.`, "/ws/trust");
      return { to, version: cur.version, page: rec.data.publicPage, more: !!rec.data.ndaTell };
    });
    if (!out) return;
    const company = await companyName(d, tenantId, out.page);
    for (let i = 0; i < out.to.length; i += 5) await Promise.all(out.to.slice(i, i + 5).map((p) =>
      sendMail(d, p.email, { t: "trust-nda-new", company, version: out.version, link: viewerLink(d, p.key, out.page) }, { tenantId, actor: "System", ip: "system" }).catch(() => undefined)));
    if (!out.more || Date.now() - start > ms) return;
  }
}
/** The company's name for an email to its viewers: its public page's, or its own when it has no public page (its members). */
const companyName = async (d: Deps, tenantId: string, page: Settings["publicPage"]) => page?.name || (await d.dir.joinPolicy(tenantId)).company;
/** Where a viewer opens the Trust Center: the workspace for a member, the public page for a visitor ("" while it is off). */
const viewerLink = (d: Deps, key: string, page: Settings["publicPage"]) => (key.startsWith("u:") ? `${d.site.origin}/ws/trust` : page?.on ? `${d.site.origin}/trust/${page.ref}` : "");

/** What a member is told when an admin or owner ends their access. */
const ACCESS_ENDED = "Your access to the Trust Center's documents under NDA was ended.";

/* ----- ending one visitor's sessions (BP-034) ----- */
const SIGNED_OUT_MS = 8 * 3600_000; // a visitor session lasts at most 8 hours (server/visitor.ts)
/** Ends the visitor sessions of one viewer that exist now; they may confirm their address again. */
const signOutVisitor = (d: Deps, tenantId: string, key: string) => d.store.kvSet("trust-signed-out", `${tenantId}|${key}`, d.now(), SIGNED_OUT_MS);
export async function visitorSignedOut(d: Deps, tenantId: string, email: string, created: number) {
  const at = await d.store.kvGet<number>("trust-signed-out", `${tenantId}|${visitorKey(d, email)}`); return !!at && created <= at;
}

export function trustRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  /** `company`: the company (name and code) is read before the unit of work (connGuard.ts) and passed in as `co`. */
  const admin = (fn: (d: Deps, t: WsTx, b: Record<string, unknown>, p: string[], a: Actor, co: Company | null, approvers: Member[]) => Promise<unknown>, opts: { company?: boolean; /** the kind it asks approval for: who could decide it is read first */ asks?: string } = {}) => wsRoute(h, "trust", async (d, r, c) => {
    refuse(trustManageBlock(c.actor.role));
    const co = opts.company ? (await d.dir.companiesOf(c.actor.id)).find((m) => m.company.id === c.actor.tenantId)?.company ?? null : null;
    const approvers = opts.asks ? await approversFor(d, c.actor, "trust", { kind: opts.asks, approverRoles: ["admin", "owner"] }) : []; // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => { await sweepApprovals(t, TRUST_KINDS); return ok((await fn(d, t, r.body, r.path, c.actor, co, approvers)) ?? { ok: true }); });
  });
  /** What members outside administration do (documents, NDA, requests, questions). While the company is closing (its closure's export
   *  window, server/closing.ts) none of it is available; its admins and owners keep reading and exporting. */
  const visitor = (fn: (d: Deps, t: WsTx, b: Record<string, unknown>, p: string[], a: Actor) => Promise<unknown>) => wsRoute(h, "trust", async (d, r, c) => {
    if (trustManageBlock(c.actor.role) && (c.a.closing || (await companyClosing(d, c.actor.tenantId)))) refuse(NOT_AVAILABLE);
    return tx(d, c, async (t) => ok(await fn(d, t, r.body, r.path, c.actor)));
  });

  /** What a member who sees the page reads (Viewer and Vendor roles), built from the company's own records and the sections it publishes.
   *  An admin's or owner's preview is what someone without access sees. `company`: its name, read before the unit of work (connGuard.ts). */
  async function publicView(d: Deps, t: WsTx, a: Actor, company: string) {
    const preview = !trustManageBlock(a.role);
    const pv = await pageView(d, t, preview ? null : memberKey(a.id), a.tier); const { view } = pv;
    return {
      company, ...view, ...(view.subprocessors ? { subprocessors: view.subprocessors.map((x) => ({ ...x, region: "—" })) } : {}),
      account: pv.mine ? { company: pv.mine.acct.company, nda: pv.nda.label, access: pv.granted, ...untilOf(pv) } : null,
      ndaTerms: { version: pv.nda.version, text: pv.nda.text }, privacyUrl: pv.privacyUrl,
      myRequests: preview ? [] : (await t.list<TrustRequest>("trust-request")).map((x) => x.data).filter((x) => x.whoId === a.id).map((x) => ({ resource: pv.requestLabel(x), status: x.status, at: x.at })),
      subscribed: (await memberSubs(t, a.id)).length > 0,
    };
  }
  const data = wsRoute(h, "trust", async (d, _r, c) => {
    if (!trustManageBlock(c.actor.role)) await (await import("../trustpublic")).drainOutbox(d, c.actor.tenantId, 5_000).catch(() => undefined); // update emails still waiting
    if (!trustManageBlock(c.actor.role)) await settleNda(d, c.actor.tenantId).catch(() => undefined); // BP-035: a version whose day has come
    return dataOf(d, c);
  });
  const dataOf = async (d: Deps, c: { actor: Actor }) => {
    // read before the unit of work (connGuard.ts): the company's name, and for its administrators the members' names
    const company = (await d.dir.companiesOf(c.actor.id)).find((m) => m.company.id === c.actor.tenantId)?.company.name ?? "";
    const names = namesOf(trustManageBlock(c.actor.role) ? [] : await membersOf(d, c.actor));
    return ok(await tx(d, c, async (t) => {
    await sweepApprovals(t, TRUST_KINDS);
    const pending = await pendingOf(t, TRUST_KINDS);
    const resources = (await t.list<Resource>("trust-resource")).map((x) => ({ ...x.data, file: x.data.file ? { name: x.data.file.name, size: x.data.file.size, can: fileCan("trust", c.actor.role) } : undefined, publishPending: pending.find((a) => a.payload.resourceId === x.id)?.id }));
    const pub = await publicView(d, t, c.actor, company);
    // a member outside administration gets only the documents the page shows them (none when the company does not publish documents)
    if (trustManageBlock(c.actor.role)) { const seen = new Set((pub.documents ?? []).map((x) => x.id)); return { resources: resources.filter((x) => seen.has(x.id)).map((x) => ({ id: x.id, name: x.name, access: x.access, status: x.status })), public: pub, filesConfigured: false }; }
    const s = (await settings(t)).data; const cur = ndaCurrent(s, t.now); const next = ndaNextOf(s); const ndaAsk = pending.find((a) => a.kind === NDA_KIND);
    const reqs = (await t.list<TrustRequest>("trust-request")).map((x) => x.data);
    const nameOf = (id: string) => resources.find((x) => x.id === id)?.name ?? "";
    const grantText = (q: TrustRequest) => (q.granted?.length ? `${q.resource}: ${q.granted.map(nameOf).filter(Boolean).join(", ")}` : q.resource);
    return {
      resources, public: pub, filesConfigured: d.files.configured, uploadMax: uploadLimitBytes(await uploadLimitMb(t)),
      accounts: (await accountsOf(d, t)).map(({ data: a }) => {
        const people = (a.people ?? []).map((p) => ({ key: p.key, email: p.email, ...(p.stated ? { stated: p.stated } : {}), nda: ndaLabel(p, cur, t.now), access: personAccess(p).map(nameOf).filter(Boolean), ...(p.until !== undefined ? { until: isoDayOf(p.until) } : {}) })); const n = people.filter((p) => p.nda.startsWith("Accepted")).length;
        return { id: a.id, company: a.company, domain: a.domain, status: a.status, revokeReason: a.revokeReason, viewers: people.map((p) => p.email), people,
          nda: n ? `Accepted by ${n} of ${people.length}` : "Pending", access: a.access.map(nameOf).filter(Boolean), accessIds: a.access };
      }),
      requests: reqs.filter((x) => x.status === "Pending").reverse(),
      decisions: reqs.filter((x) => x.status !== "Pending").reverse().map((x) => ({ at: x.decidedAt ?? x.at, who: x.who, resource: grantText(x), decision: x.status, by: x.by ?? "", note: x.note ?? "" })),
      blocked: s.blocked.map((b) => b.domain), chatbot: s.chatbot,
      nda: { version: cur.version, text: cur.text, sha256: cur.sha256, at: cur.at, by: cur.by, approvedBy: cur.approvedBy ?? "",
        next: next && next.startsMs > t.now ? { version: next.version, starts: isoDayOf(next.startsMs), again: !next.keep, approvedBy: next.approvedBy ?? "", sha256: next.sha256 } : null, pending: ndaAsk?.id ?? null,
        versions: ndaVersions(s, t.now).map((x) => ({ version: x.version, at: x.at, by: x.by, sha256: x.sha256 })).reverse() },
      publicPage: { on: !!s.publicPage?.on, ref: s.publicPage?.ref ?? "", since: s.publicPage?.since ?? "", by: s.publicPage?.by ?? "", pending: pending.find((a) => a.kind === "trust.public-page")?.id ?? null, mail: mailConfigured(d) },
      privacyUrl: privacyHref(s.privacyUrl),
      sections: sectionsOf(s.sections), sectionsPending: pending.find((a) => a.kind === "trust.section-controls")?.id ?? null,
      chats: (await t.list<Chat>("trust-chat")).map((x) => x.data).reverse().slice(0, 200).map((x) => ({ at: x.at, who: x.who, q: x.q, a: x.a })),
      subscribers: (await t.count("trust-sub", { token: { gt: "" } })) + (await t.count("trust-sub", { userId: { gt: "" } })), // visitors by email and members; not those who ended it
      activity: (await t.list<{ at: string; who: string; what: string }>("trust-activity")).map((x) => x.data).reverse().slice(0, 50),
      modeHist: (await t.list<{ at: string; who: string; change: string }>("trust-history")).map((x) => x.data).reverse().slice(0, 50),
      // the wording of a decided NDA request is not sent again (up to 20,000 characters each); a pending one is, for the person deciding
      approvals: (await approvalsView(t, TRUST_KINDS, names)).map((a) => (a.kind === NDA_KIND && a.status !== "Pending" ? { ...a, payload: { ...a.payload, text: "" } } : a)),
    };
    }));
  };

  /* ----- administration ----- */
  const approve = wsRoute(h, "trust", async (d, r, c) => {
    refuse(trustManageBlock(c.actor.role)); const me = c.actor;
    const ms = await membersOf(d, me); const grantDays = settingOf<number>(await governanceIn(d, me), "trust.grantDays"); // read before the unit of work (connGuard.ts)
    // a refusal for a blocked domain is recorded: that unit of work commits, then the refusal is answered
    const out = await tx(d, c, async (t) => {
      const rec = (await t.get<TrustRequest>("trust-request", str(r.path[3], 20))) ?? missing("Request"); const q = rec.data;
      if (q.status !== "Pending") invalid("This request was already decided.");
      const s = (await settings(t)).data;
      if (blockedBy(q.who, s.blocked.map((b) => b.domain)).length) { await t.audit("trust.access.approve.denied", `${q.id} (blocked domain)`, "Policy"); return "blocked"; }
      if (q.whoId === me.id) refuse("Segregation of duties: you raised this request, so another admin or owner must approve it.");
      // a request from the public page carries only an address: the approver's own, or any member's, is refused (members use the workspace)
      if (!q.whoId) {
        const mine = await emailOf(d, me.id); if (q.who === mine) refuse("Segregation of duties: you raised this request, so another admin or owner must approve it.");
        for (const m of ms) if ((await emailOf(d, m.id)) === q.who) refuse("This address belongs to a member of your company. Members open documents in the workspace, not through the public page.");
      }
      if (blockedBy(q.who, Object.keys(s.unblocked)).some((dom) => s.unblocked[dom] === me.id)) refuse("Segregation of duties: you unblocked this domain, so another admin or owner must approve its requests.");
      // the approver chooses which documents under NDA to grant; none chosen is refused
      const grant = await grantOf(t, q, r.body.resourceIds);
      q.status = "Approved"; q.by = me.name; q.byId = me.id; q.decidedAt = isoDayOf(t.now); q.granted = grant.ids; await t.update("trust-request", rec.id, q, rec.version);
      const key = q.whoId ? memberKey(q.whoId) : visitorKey(d, q.who);
      const until = t.now + grantDays * DAY_MS;
      const acc = (await accountsOf(d, t)).find((x) => x.data.domain === domainOf(q.who)); let fresh = true;
      if (acc) {
        const a = acc.data; const people = a.people ?? [];
        if (a.status === "Revoked") { a.status = "Active"; a.nda = "Pending"; delete a.ndaBy; a.access = []; people.length = 0; } // a revoked account starts over
        // GAP-061: the chosen documents go to the requester only; nobody else on the account receives them
        const p = people.find((x) => x.key === key);
        // phase 3a: an approval (re)starts this person's period (trust.grantDays); what they held before ends with it
        if (p) { fresh = !p.nda; p.email = q.who; p.access = [...new Set([...liveAccess(p, t.now), ...grant.ids])]; p.until = until; delete p.warnedFor; if (q.stated) p.stated = q.stated; } else people.push({ key, email: q.who, access: [...grant.ids], until, ...(q.stated ? { stated: q.stated } : {}) });
        a.people = people; a.access = [...new Set(people.flatMap(personAccess))]; a.viewers = people.map((x) => x.email); await t.update("trust-account", acc.id, a, acc.version);
      } else {
        const id = `TA-${await t.next("trust-account", 0)}`;
        await t.insert("trust-account", id, { id, company: q.company, domain: domainOf(q.who), nda: "Pending", viewers: [q.who], people: [{ key, email: q.who, access: [...grant.ids], until, ...(q.stated ? { stated: q.stated } : {}) }], access: grant.ids, status: "Active" } satisfies Account);
      }
      const names = grant.names.join(", ");
      await t.audit("trust.access.approved", `${q.id}: ${q.company} → ${names}, granted to the requester only, until ${isoDayOf(until)}`, "Policy");
      await t.notify(q.whoId, `Your request for ${q.resource} was approved: ${names}, until ${isoDayOf(until)}.${fresh ? " Accept the NDA on the Trust Center to open them." : ""}`, "/ws/trust");
      return { who: q.who, visitor: !q.whoId, resource: names, key, until: isoDayOf(until), page: (await settings(t)).data.publicPage };
    });
    if (out === "blocked") return err(403, "Blocked domain: this request cannot be approved.");
    // a visitor without an account has no bell: they are told by email
    if (out.visitor && out.page) await sendMail(d, out.who, { t: "trust-decided", company: out.page.name, resource: out.resource, approved: true, note: "", until: out.until, link: viewerLink(d, out.key, out.page) }, { tenantId: me.tenantId, actor: me.name, ip: r.ip });
    return ok({ ok: true });
  });
  const deny = wsRoute(h, "trust", async (d, r, c) => {
    refuse(trustManageBlock(c.actor.role));
    const out = await tx(d, c, async (t) => denyIn(t, r.body, r.path, c.actor));
    // after the decision committed: a visitor without an account is told by email
    if (out.mailTo && out.page) await sendMail(d, out.mailTo, { t: "trust-decided", company: out.page.name, resource: out.resource, approved: false, note: out.note, link: viewerLink(d, "", out.page) }, { tenantId: c.actor.tenantId, actor: c.actor.name, ip: r.ip });
    return ok({ ok: true });
  });
  async function denyIn(t: WsTx, b: Record<string, unknown>, p: string[], me: Actor) {
    const rec = (await t.get<TrustRequest>("trust-request", str(p[3], 20))) ?? missing("Request"); const q = rec.data;
    if (q.status !== "Pending") invalid("This request was already decided.");
    const note = txt(b.note, 300);
    q.status = "Denied"; q.by = me.name; q.byId = me.id; q.note = note; q.decidedAt = isoDayOf(t.now); await t.update("trust-request", rec.id, q, rec.version);
    await t.audit("trust.access.denied", `${q.id}: ${q.company} → ${q.resource}${note ? `; note: ${note}` : ""}`, "Policy");
    await t.notify(q.whoId, `Your request for ${q.resource} was declined${note ? `: ${note}` : "."}`, "/ws/trust");
    return { mailTo: q.whoId ? "" : q.who, page: (await settings(t)).data.publicPage, resource: q.resource, note };
  }
  /** Whether this viewer still held documents, or was still to be told that theirs ended. */
  const heldDocs = (p: Person) => personAccess(p).length > 0 || p.endUntold !== undefined;
  /** Revokes a whole account at once. Its visitors are signed out, and everyone who held documents, or was still to be told that theirs ended,
   *  is told once that their access ended, as when one viewer is revoked (never the reason, and never the person who did it). */
  const revoke = wsRoute(h, "trust", async (d, r, c) => {
    refuse(trustManageBlock(c.actor.role)); const reach = await reachable(d, c.actor.tenantId, c.actor.id);
    const out = await tx(d, c, async (t) => {
      await accountsOf(d, t); // records from before get their people first
      const rec = (await t.get<Account>("trust-account", str(r.path[3], 20))) ?? missing("Account"); const a = rec.data;
      if (a.status === "Revoked") invalid("Access is already revoked.");
      const reason = txt(r.body.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
      const people = a.people ?? []; const tell = people.filter((p) => heldDocs(p) && reach(p));
      a.status = "Revoked"; a.viewers = []; a.people = []; a.access = []; a.revokeReason = reason; await t.update("trust-account", rec.id, a, rec.version);
      await t.audit("trust.account.revoked", `${a.company}; reason: ${reason}`, "Policy");
      for (const p of tell) if (p.key.startsWith("u:")) await t.notify(p.key.slice(2), ACCESS_ENDED, "/ws/trust");
      return { a, people, tell, page: (await settings(t)).data.publicPage };
    });
    for (const p of out.people) if (p.key.startsWith("e:")) await signOutVisitor(d, c.actor.tenantId, p.key);
    for (let i = 0; i < out.tell.length; i += 5) await Promise.all(out.tell.slice(i, i + 5).map((person) =>
      tellRemoved(d, { person, page: out.page }, "", { tenantId: c.actor.tenantId, actor: c.actor.name, ip: r.ip }).catch(() => undefined)));
    return ok(out.a);
  });
  /** BP-034: one viewer of an active account, by their key, and the reason (at least 10 characters). */
  async function viewerIn(t: WsTx, b: Record<string, unknown>, p: string[]) {
    const rec = (await t.get<Account>("trust-account", str(p[3], 20))) ?? missing("Account"); const a = rec.data;
    if (a.status !== "Active") invalid("Access is already revoked.");
    const key = str(b.viewer, 80); const person = (a.people ?? []).find((x) => x.key === key) ?? missing("Viewer");
    const reason = txt(b.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
    return { rec, a, person, reason };
  }
  const saveViewers = async (t: WsTx, rec: Rec<Account>) => {
    const a = rec.data; a.viewers = a.people!.map((x) => x.email); a.access = [...new Set(a.people!.flatMap(personAccess))]; await t.update("trust-account", rec.id, a, rec.version);
  };
  const docNames = async (t: WsTx, ids: string[]) => { const m = await t.getMany<Resource>("trust-resource", ids); return m.map((x) => x.data.name).join(", ") || "no documents"; };
  /** BP-034: revokes one viewer at once: their documents, their place on the account and their visitor sessions. Colleagues keep theirs, and
   *  the record of their NDA acceptance stays. */
  const revokeViewer = wsRoute(h, "trust", async (d, r, c) => {
    refuse(trustManageBlock(c.actor.role)); const reach = await reachable(d, c.actor.tenantId, c.actor.id);
    const out = await tx(d, c, async (t) => {
      await accountsOf(d, t); // records from before get their people first
      const { rec, a, person, reason } = await viewerIn(t, r.body, r.path);
      const held = await docNames(t, personAccess(person)); const tell = heldDocs(person) && reach(person); a.people = a.people!.filter((x) => x !== person); await saveViewers(t, rec);
      await t.audit("trust.viewer.revoked", `${a.company}: ${maskEmail(person.email)} (had ${held}); reason: ${reason}`, "Policy");
      if (tell && person.key.startsWith("u:")) await t.notify(person.key.slice(2), ACCESS_ENDED, "/ws/trust");
      return { person, tell, page: (await settings(t)).data.publicPage };
    });
    if (out.person.key.startsWith("e:")) await signOutVisitor(d, c.actor.tenantId, out.person.key);
    if (out.tell) await tellRemoved(d, out, "", { tenantId: c.actor.tenantId, actor: c.actor.name, ip: r.ip });
    return ok({ ok: true });
  });
  /** BP-034: takes one document back from one viewer at once; they keep the others. */
  const removeDocument = wsRoute(h, "trust", async (d, r, c) => {
    refuse(trustManageBlock(c.actor.role)); const reach = await reachable(d, c.actor.tenantId, c.actor.id);
    const out = await tx(d, c, async (t) => {
      await accountsOf(d, t);
      const { rec, a, person, reason } = await viewerIn(t, r.body, r.path); const id = str(r.body.resourceId, 20);
      const had = personAccess(person); if (!id || !had.includes(id)) missing("Document");
      const name = await docNames(t, [id]); const before = await docNames(t, had);
      person.access = had.filter((x) => x !== id); await saveViewers(t, rec);
      await t.audit("trust.viewer.document_removed", `${a.company}: ${maskEmail(person.email)} no longer has ${name}; before: ${before}; now: ${await docNames(t, person.access)}; reason: ${reason}`, "Policy");
      if (person.key.startsWith("u:") && reach(person)) await t.notify(person.key.slice(2), `${name} is no longer shared with you on the Trust Center.`, "/ws/trust");
      return { person, page: (await settings(t)).data.publicPage, name };
    });
    if (reach(out.person)) await tellRemoved(d, out, out.name, { tenantId: c.actor.tenantId, actor: c.actor.name, ip: r.ip });
    return ok({ ok: true });
  });
  /** The viewer is emailed that access ended (after it committed). The reason stays in the company's log. */
  const tellRemoved = async (d: Deps, x: { person: Person; page: Settings["publicPage"] }, resource: string, log: { tenantId: string; actor: string; ip: string }) =>
    sendMail(d, x.person.email, { t: "trust-access-removed", company: await companyName(d, log.tenantId, x.page), resource, link: viewerLink(d, x.person.key, x.page) }, log);
  /** BP-037: the lasting NDA records, newest first: one account's, or all of them (what the export is built from). */
  const ndaRecordsOf = async (t: WsTx, accountId?: string) => {
    const out: NdaRecord[] = []; await t.scan<NdaRecord>(NDA_RECORD, accountId ? { accountId } : {}, (b) => { out.push(...b.map((x) => x.data)); }, { batch: 1000 });
    return out.sort((x, y) => y.atMs - x.atMs).map((x) => ({ id: x.id, accountId: x.accountId, account: x.account, email: x.email, name: x.name || NOT_GIVEN, org: x.org || NOT_GIVEN, version: x.version, sha256: x.sha256, at: x.at, until: isoDayOf(x.until), ip: x.ip, basis: x.basis }));
  };
  const accountNda = admin(async (_d, t, _b, p) => { const rec = (await t.get<Account>("trust-account", str(p[3], 20))) ?? missing("Account"); return { records: await ndaRecordsOf(t, rec.id) }; });
  const ndaRecords = admin(async (_d, t) => ({ records: await ndaRecordsOf(t) }));
  /** BP-022: the company's own privacy notice for its Trust Center (https), shown beside the request form. A company admin's decision. */
  const privacy = admin(async (_d, t, b, _p, me) => {
    if (me.role !== "admin") refuse("Only a company admin can change the privacy notice link.");
    const v = privacyLink(b.url); if ("error" in v) invalid(v.error);
    const url = (v as { url: string }).url; const rec = await settings(t); const from = privacyHref(rec.data.privacyUrl);
    if (url === from) invalid(url ? "That is the link already." : "No link is set.");
    if (url) rec.data.privacyUrl = url; else delete rec.data.privacyUrl; await t.update("trust-settings", rec.id, rec.data, rec.version);
    await t.audit("trust.privacy_link.changed", `${from || "none"} → ${url || "none"}`, "Policy"); await history(t, url ? "Privacy notice link set" : "Privacy notice link removed");
    return { url };
  });
  const block = admin(async (_d, t, b, _p, me) => {
    const dom = txt(b.domain, 253).toLowerCase().replace(/^@/, ""); if (!DOMAIN_RE.test(dom)) invalid("Enter a domain such as example.com.");
    const rec = await settings(t); const s = rec.data;
    if (s.blocked.some((x) => x.domain === dom)) invalid(`${dom} is already blocked.`);
    s.blocked.push({ domain: dom, by: me.name, at: isoDayOf(t.now) }); delete s.unblocked[dom]; await t.update("trust-settings", rec.id, s, rec.version);
    await t.audit("trust.domain.blocked", dom, "Policy");
    return dom;
  });
  const unblock = admin(async (_d, t, b, p, me) => {
    const dom = str(decodeURIComponent(p[3] ?? ""), 253).toLowerCase(); const reason = txt(b.reason, 300);
    if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
    const rec = await settings(t); const s = rec.data;
    if (!s.blocked.some((x) => x.domain === dom)) missing("Blocked domain");
    s.blocked = s.blocked.filter((x) => x.domain !== dom); s.unblocked[dom] = me.id; await t.update("trust-settings", rec.id, s, rec.version);
    await t.audit("trust.domain.unblocked", `${dom}; reason: ${reason}`, "Policy");
    return dom;
  });
  /** The anonymous public page: turning it on is a request a second admin or owner approves; turning it off is immediate. */
  const publicPage = admin(async (_d, t, b, _p, me, co, approvers) => {
    const rec = await settings(t); const s = rec.data;
    if (b.enabled !== true) {
      if (!s.publicPage?.on) invalid("The public page is already off.");
      s.publicPage = { ...s.publicPage!, on: false }; await t.update("trust-settings", rec.id, s, rec.version);
      await history(t, "Public page turned off"); await t.audit("trust.public_page.disabled", `/trust/${s.publicPage.ref}`, "Policy");
      return { on: false, pending: false };
    }
    if (s.publicPage?.on) invalid("The public page is already on.");
    if ((await pendingOf(t, ["trust.public-page"])).length) invalid("Turning the public page on is already awaiting approval.");
    if (!co) invalid("Company not found.");
    assertApprovers(me, approvers, { kind: "trust.public-page", forbid: [], needs: 1, none: NO_PUBLISH_APPROVER });
    await t.request({ kind: "trust.public-page", title: `Turn on the public Trust Center page (/trust/${co!.ref})`, subject: "public-page", payload: { name: co!.name, ref: co!.ref }, needs: 1, approverRoles: ["admin", "owner"], forbid: [me.id], ttlMs: 24 * 3600_000 });
    await t.audit("trust.public_page.requested", `/trust/${co!.ref}`, "Policy");
    return { on: false, pending: true };
  }, { company: true, asks: "trust.public-page" });
  /** What visitors can see: hiding any section, or showing one, is immediate, except showing the live control status, which a second admin
   *  or owner approves (four-eyes `trust.section-controls`, the requester can never approve it). Every change is audited and in the history. */
  const sections = admin(async (_d, t, b, _p, me, _co, approvers) => {
    const k: TrustSection = isTrustSection(b.section) ? b.section : invalid("Choose a section of the page.");
    const on = b.on === true; const rec = await settings(t); const cur = sectionsOf(rec.data.sections); const label = sectionLabel(k);
    if (k === "controls" && on && (await pendingOf(t, ["trust.section-controls"])).length) invalid("Showing the live control status is already awaiting approval.");
    if (cur[k] === on) invalid(`${label} is already ${on ? "shown" : "hidden"}.`);
    if (k === "controls" && on) {
      assertApprovers(me, approvers, { kind: "trust.section-controls", forbid: [], needs: 1, none: NO_PUBLISH_APPROVER });
      await t.request({ kind: "trust.section-controls", title: "Show the live control status on the Trust Center", subject: "section-controls", payload: { section: "controls" }, needs: 1, approverRoles: ["admin", "owner"], forbid: [me.id], ttlMs: 24 * 3600_000 });
      await t.audit("trust.section.requested", `${label} → shown`, "Policy");
      await history(t, `Asked to show ${label.toLowerCase()} to visitors (needs a second admin or owner)`);
      return { section: k, on: false, pending: true };
    }
    rec.data.sections = { ...cur, [k]: on }; await t.update("trust-settings", rec.id, rec.data, rec.version);
    await t.audit("trust.section.changed", `${label} → ${on ? "shown" : "hidden"}`, "Policy");
    await history(t, `${label} ${on ? "shown to" : "hidden from"} visitors`);
    return { section: k, on, pending: false };
  }, { asks: "trust.section-controls" });
  const chatbot = admin(async (_d, t, b) => {
    const on = b.enabled === true; const rec = await settings(t); rec.data.chatbot = on; await t.update("trust-settings", rec.id, rec.data, rec.version);
    await t.audit(on ? "trust.chatbot.enabled" : "trust.chatbot.disabled", "Trust Center chatbot", "Policy");
    return on;
  });
  const publish = admin(async (_d, t, b, _p, me) => {
    const name = txt(b.name, 160); if (!name) invalid("Resource name is required."); { const bad = recordTitleBlock("Document name", name); if (bad) invalid(bad); }
    if ((await t.list<Resource>("trust-resource")).some((x) => x.data.name.toLowerCase() === name.toLowerCase())) invalid("A document with this name is already listed.");
    if (b.access === "Public") invalid(NEEDS_FILE); // a new document has no file yet
    const id = `TRS-${await t.next("trust-resource", 0)}`;
    await t.insert("trust-resource", id, { id, name, access: "On request, NDA", status: "Active", editedBy: me.name, editedById: me.id, at: isoDayOf(t.now) } satisfies Resource);
    await t.audit("trust.resource.published", name, "Policy"); await history(t, `${name} published on request, NDA`);
    return { name, id };
  });
  const visibility = admin(async (_d, t, _b, p, me, _co, approvers) => {
    const rec = (await t.get<Resource>("trust-resource", str(p[3], 20))) ?? missing("Resource"); const x = rec.data;
    if (x.access === "Public") {
      x.access = "On request, NDA"; delete x.publishedAt; x.editedBy = me.name; x.editedById = me.id; await t.update("trust-resource", rec.id, x, rec.version);
      await t.audit("trust.visibility.changed", `${x.name} → On request, NDA`, "Policy"); await history(t, `${x.name} made private`);
      return { name: x.name, access: x.access, pending: false };
    }
    if ((await pendingOf(t, TRUST_KINDS)).some((a) => a.payload.resourceId === x.id)) invalid("Publishing is already awaiting approval.");
    { const bad = publishBlock(!!x.file); if (bad) invalid(bad); }
    assertApprovers(me, approvers, { kind: "trust.publish", forbid: [x.editedById], needs: 1, none: NO_PUBLISH_APPROVER });
    await t.request({ kind: "trust.publish", title: `Make "${x.name.slice(0, 100)}" public`, subject: x.id, payload: { resourceId: x.id, mode: "toggle" }, needs: 1, approverRoles: ["admin", "owner"],
      forbid: [x.editedById], ttlMs: 24 * 3600_000 });
    await t.audit("trust.visibility.publish_requested", x.name, "Policy", false, { record: { kind: "trust-resource", id: x.id } });
    return { name: x.name, access: x.access, pending: true };
  }, { asks: "trust.publish" });
  /** Phase 3b: marks a document highly sensitive (a pen-test report) or not. On the Regulated tier a highly sensitive document under NDA is
   *  view-only for people outside the company (stamped, never downloaded). One admin or owner, audited. */
  const sensitivity = admin(async (_d, t, b, p, me) => {
    const rec = (await t.get<Resource>("trust-resource", str(p[3], 20))) ?? missing("Resource"); const x = rec.data; const on = b.sensitive === true;
    if (!!x.sensitive === on) invalid(on ? "This document is already marked highly sensitive." : "This document is not marked highly sensitive.");
    if (on) x.sensitive = true; else delete x.sensitive; x.editedBy = me.name; x.editedById = me.id; await t.update("trust-resource", rec.id, x, rec.version);
    await t.audit("trust.resource.sensitivity", `${x.name} → ${on ? "highly sensitive (view-only on the Regulated plan)" : "not highly sensitive"}`, "Policy", false, { record: { kind: "trust-resource", id: x.id } });
    return { name: x.name, sensitive: on };
  });
  /** The document's file (replacing any earlier one), checked and stored privately under the company. */
  const upload = wsRoute(h, "trust", async (d, r, c) => {
    refuse(trustManageBlock(c.actor.role));
    if (!d.files.configured) invalid("File storage is not set up yet. Ask your administrator to configure it.");
    const f = await acceptUpload(d, c.actor, r, "trust"); // WS5: name, type, size, content, malware scan
    // phase 3b: on the Regulated tier a document is a PDF or a picture, so every copy served outside the company can be stamped
    if (c.actor.tier === "regulated" && !STAMPABLE_EXT.includes(f.ext)) invalid(STAMPABLE_ONLY);
    return tx(d, c, async (t) => {
      const rec = (await t.get<Resource>("trust-resource", str(r.path[3], 20))) ?? missing("Resource"); const x = rec.data;
      if ((await pendingOf(t, TRUST_KINDS)).some((a) => a.payload.resourceId === x.id)) invalid("Publishing is awaiting approval. Withdraw it before changing the file.");
      const wasPublic = x.access === "Public"; if (wasPublic) { x.access = "On request, NDA"; delete x.approvedBy; delete x.publishedAt; } // a new file is approved again before it is public
      const path = `${c.actor.tenantId}/TRUST/${crypto.randomUUID()}.${f.ext}`; await d.files.put(path, f.bytes, f.type);
      const old = x.file?.path; x.file = { path, name: f.name, size: f.size, type: f.type, sha256: f.sha256, scan: f.scan }; x.editedBy = c.actor.name; x.editedById = c.actor.id;
      await t.update("trust-resource", rec.id, x, rec.version);
      if (old) await d.files.remove([old]).catch(() => undefined);
      await t.audit("trust.resource.file", `${x.name}: ${f.name}${wasPublic ? "; back to on request until its publication is approved again" : ""}`, "Policy");
      await history(t, `${x.name}: file ${f.name}${wasPublic ? " (back to on request)" : ""}`);
      return ok({ name: f.name });
    });
  });

  /* ----- what visitors do ----- */
  /** A member asks for documents under NDA (naming none: their names are not shown) with a reason; a public document is opened directly. */
  const requestAccess = visitor(async (d, t, b, _p, me) => {
    if (!sectionsOf((await settings(t)).data.sections).documents) missing("Resource");
    const rid = str(b.resourceId, 20); const rec = rid ? await t.get<Resource>("trust-resource", rid) : null;
    const mine = accountFor(await accountsOf(d, t), memberKey(me.id));
    // naming a document under NDA that is not granted to them answers as if it did not exist (no probing of ids or names)
    if (rid && (!rec || (isNdaDoc(rec.data.access) && !liveAccess(mine?.person, t.now).includes(rec.id)))) missing("Resource");
    const em = await emailOf(d, me.id); if (!em) invalid("Your account has no email address.");
    // paging phase 1b: counted by person and hour, and by status, in every request of the company (never a list cut at 5,000)
    if ((await t.count("trust-request", { whoId: me.id, atMs: { gt: t.now - 3600_000 } })) >= 3) invalid("Too many requests. Please wait an hour before trying again.");
    if (rec) return { queued: false };
    const reason = txt(b.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
    if ((await t.find<TrustRequest>("trust-request", { whoId: me.id, status: "Pending" })).some((x) => !x.data.resourceId) || (await t.count("trust-request", { status: "Pending" })) >= 200) return { queued: false };
    const id = `TR-${await t.next("trust-request", 0)}`;
    await t.insert("trust-request", id, { id, who: em, whoId: me.id, company: labelOf(em), resource: NDA_DOCS, resourceId: "", reason, at: isoDayOf(t.now), atMs: t.now, status: "Pending", stated: { name: me.name } } satisfies TrustRequest);
    await t.audit("trust.access.requested", `${id}: ${NDA_DOCS}`, "Policy");
    return { queued: true };
  });
  /** Each viewer accepts the NDA for themselves; it never covers a colleague. */
  /** Phase 3c: of the version they read (`version`), lapsing after trust.ndaMonths; a new version asks everyone again. */
  const nda = wsRoute(h, "trust", async (d, r, c) => {
    const me = c.actor; if (trustManageBlock(me.role) && (c.a.closing || (await companyClosing(d, me.tenantId)))) refuse(NOT_AVAILABLE);
    const months = settingOf<number>(await governanceIn(d, me), "trust.ndaMonths"); // read before the unit of work (connGuard.ts)
    const company = (await d.dir.companiesOf(me.id)).find((m) => m.company.id === me.tenantId)?.company.name ?? "";
    const done = await tx(d, c, async (t) => {
      const mine = accountFor(await accountsOf(d, t), memberKey(me.id));
      if (!mine) invalid("You have no Trust Center access yet. Request documents first.");
      const cur = ndaCurrent((await settings(t)).data, t.now);
      const out = acceptNda(mine!.person, cur, r.body.version, t.now, months, me.name); if (out.refused) throw new WsRefused(out.refused, out.status!);
      await t.update("trust-account", mine!.rec.id, mine!.acct, mine!.rec.version);
      const rec = await recordNda(t, mine!, cur, { email: (await emailOf(d, me.id)) || mine!.person.email, name: me.name, userId: me.id }); // BP-037
      await t.audit("trust.nda.accepted", `${mine!.acct.company} by ${me.name}: version ${cur.version} (sha256 ${cur.sha256.slice(0, 16)}), until ${isoDayOf(mine!.person.nda!.until!)}`, "Policy", false, { record: { kind: NDA_RECORD, id: rec.id } });
      return { rec, text: cur.text };
    });
    const copied = await sendNdaCopy(d, company, done.rec, done.text, { tenantId: me.tenantId, actor: me.name, ip: r.ip });
    return ok({ ok: true, copied });
  });
  /** Phase 3c, BP-035: an admin or owner asks for a new version of the company's NDA, the first one included; a different admin or owner
   *  approves it (four-eyes `trust.nda`). It starts when approved, or on `starts`; unless `again` is false, every acceptance of an earlier
   *  version stops opening documents then. Earlier versions are kept (what each person accepted). */
  const ndaTerms = admin(async (_d, t, b, _p, me, _co, approvers) => {
    const text = typeof b.text === "string" ? b.text.replace(/\r\n?/g, "\n").trim() : "";
    if (text.length < NDA_TEXT_MIN || text.length > NDA_TEXT_MAX) invalid(`The NDA needs ${NDA_TEXT_MIN} to ${NDA_TEXT_MAX.toLocaleString("en-GB")} characters.`);
    const rec = await settings(t); const s = rec.data; const cur = ndaCurrent(s, t.now);
    if (text === cur.text) invalid("That is the version in force already.");
    if (ndaVersions(s, t.now).length >= NDA_VERSIONS_MAX) invalid(`At most ${NDA_VERSIONS_MAX} versions are kept. Contact support.`);
    const at = ndaStart(b.starts, t.now); if ("error" in at) invalid(at.error);
    const starts = (at as { starts: number | null }).starts; const again = b.again !== false;
    if ((await pendingOf(t, [NDA_KIND])).length) invalid("A new version is already awaiting approval. It is decided or withdrawn first.");
    assertApprovers(me, approvers, { kind: NDA_KIND, forbid: [me.id], needs: 1, none: "Nobody could approve this: it needs an active admin or owner other than you. Resume or invite one first." });
    const payload: NdaAsk = { base: cur.version, text, sha256: sha(text), again, starts: starts === null ? null : isoDayOf(starts), replaces: waiting(s.ndaNext && s.ndaNext.startsMs > t.now ? s.ndaNext : undefined) };
    const when = `${payload.starts ? `starts on ${payload.starts}` : "starts when approved"}${payload.replaces ? `; replaces the approved version that was to start on ${payload.replaces.starts}` : ""}`;
    await t.request({ kind: NDA_KIND, title: `Publish version ${cur.version + 1} of the Trust Center NDA (${when}; ${again ? "current viewers accept again" : "current acceptances stay valid"})`, subject: "nda", payload: { ...payload }, needs: 1, approverRoles: ["admin", "owner"], forbid: [me.id], ttlMs: 24 * 3600_000 });
    await t.audit("trust.nda.version.requested", `version ${cur.version + 1} (sha256 ${payload.sha256.slice(0, 16)}), ${when}; ${again ? "current viewers accept again" : "current acceptances stay valid until they lapse"}`, "Policy");
    await history(t, `Asked to publish NDA version ${cur.version + 1} (needs a second admin or owner)`);
    return { version: cur.version + 1, pending: true };
  }, { asks: NDA_KIND });
  /** BP-035: an approved version that has not started is withdrawn at once, with a reason: the wording in force simply stays. `sha256` names
   *  the version the person saw. Once it has started, only a new version changes the wording. */
  const withdrawNda = admin(async (_d, t, b) => {
    const rec = await settings(t); const s = rec.data; const n = ndaNextOf(s);
    if (!n || n.startsMs <= t.now) return invalid("No approved version is waiting to start.");
    if (str(b.sha256, 64) !== n.sha256) throw new WsRefused("The version waiting to start changed since you opened the page. Check it, then try again.", 409);
    const reason = txt(b.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
    delete s.ndaNext; await t.update("trust-settings", rec.id, s, rec.version); const day = isoDayOf(n.startsMs);
    await t.audit("trust.nda.version.withdrawn", `version ${n.version} (sha256 ${n.sha256.slice(0, 16)}), requested by ${n.by}, approved by ${n.approvedBy}, was to start on ${day}; version ${ndaCurrent(s, t.now).version} stays in force; reason: ${reason}`, "Policy");
    await history(t, `NDA version ${n.version}, to start on ${day}, withdrawn`); await tellNdaDropped(t, n, "withdrawn");
    return { version: n.version };
  });
  const subscribe = visitor(async (d, t, _b, _p, me) => {
    if ((await memberSubs(t, me.id)).length) invalid("You are already subscribed.");
    const id = memberSubId(me.id); const was = await t.get("trust-sub", id); const sub = { userId: me.id, at: isoDayOf(t.now) };
    if (was) await t.update("trust-sub", id, sub, was.version); else await t.insert("trust-sub", id, sub); // again after unsubscribing
    await t.audit("trust.subscribed", me.name, "Policy");
    return { ok: true };
  });
  /** GAP-062: a member stops their own subscription to updates. */
  const unsubscribe = visitor(async (_d, t, _b, _p, me) => {
    const recs = await memberSubs(t, me.id); if (!recs.length) invalid("You are not subscribed.");
    for (const x of recs) await t.update("trust-sub", x.id, { ended: isoDayOf(t.now) }, x.version);
    await t.audit("trust.unsubscribed", me.name, "Policy");
    return { ok: true };
  });
  const ask = visitor(async (_d, t, b, _p, me) => {
    const q = txt(b.q, 1000); if (!q) invalid("Enter a question first");
    // paging phase 1b: the person's questions of the last hour are counted (questions are never pruned)
    if ((await t.count("trust-chat", { whoId: me.id, atMs: { gt: t.now - 3600_000 } })) >= 20) invalid("Too many questions. Please wait an hour before asking again.");
    const cfg = (await settings(t)).data; const ans = cfg.chatbot ? botAnswer(q, await publicAnswers(t, cfg)) : null;
    const reply = ans ?? noAnswerText({ documents: canAskDocs({ shown: sectionsOf(cfg.sections).documents, nda: await hasNdaDocs(t), known: true, mail: false }), known: true });
    const id = `TC-${await t.next("trust-chat", 0)}`;
    await t.insert("trust-chat", id, { id, at: isoDayOf(t.now), atMs: t.now, who: me.name, whoId: me.id, q, a: reply, answered: !!ans } satisfies Chat);
    await t.audit("trust.question.asked", q.slice(0, 60), "Policy");
    return { ans, reply };
  });

  return {
    "GET ws/data/trust": data,
    "POST ws/trust/requests/:id/approve": approve, "POST ws/trust/requests/:id/deny": deny, "POST ws/trust/accounts/:id/revoke": revoke,
    "POST ws/trust/accounts/:id/viewers/revoke": revokeViewer, "POST ws/trust/accounts/:id/viewers/documents/remove": removeDocument, "GET ws/trust/accounts/:id/nda-records": accountNda, "GET ws/trust/nda-records": ndaRecords,
    "POST ws/trust/privacy-link": privacy,
    "POST ws/trust/blocked-domains": block, "POST ws/trust/blocked-domains/:domain/delete": unblock, "POST ws/trust/chatbot": chatbot, "POST ws/trust/public-page": publicPage, "POST ws/trust/sections": sections,
    "POST ws/trust/resources": publish, "POST ws/trust/resources/:id/visibility": visibility, "POST ws/trust/resources/:id/sensitivity": sensitivity, "POST ws/trust/resources/:id/file": upload,
    "POST ws/trust/access-requests": requestAccess, "POST ws/trust/nda": nda, "POST ws/trust/nda-terms": ndaTerms, "POST ws/trust/nda-terms/scheduled/withdraw": withdrawNda, "POST ws/trust/subscriptions": subscribe, "POST ws/trust/subscriptions/cancel": unsubscribe, "POST ws/trust/questions": ask,
  };
}

/** WS2: a Trust Center document for the viewer or a download by a member. Administration (admins, owners) opens any document; anyone else
 *  only what the page shows them: the documents section is published, and a document under NDA is granted to them (GAP-061; otherwise it
 *  does not exist: 404) and they accepted the NDA. While the company is closing, members outside administration open nothing. A document
 *  holds one file, so its file id is the document id. Opening it is also recorded in the Trust Center's activity. */
export const trustFiles: FileSurfaceDef = {
  mod: "trust",
  async before(d, a, closing) { if (trustManageBlock(a.role) && (closing || (await companyClosing(d, a.tenantId)))) refuse(NOT_AVAILABLE); },
  async find(t, a, id, fileId, d) {
    const rec = (await t.get<Resource>("trust-resource", str(id, 20))) ?? missing("Resource"); const x = rec.data;
    if (fileId !== rec.id) missing("File");
    let stamp: ReturnType<typeof trustStamp> | undefined; // phase 3b: a document under NDA opened by someone outside administration
    if (trustManageBlock(a.role)) {
      // outside administration: only what the page shows this member (documents published, and one under NDA only once granted to them)
      if (!sectionsOf((await settings(t)).data.sections).documents) missing("Resource");
      if (x.access !== "Public") {
        const mine = accountFor(await accountsOf(d, t), memberKey(a.id));
        if (!mine || !liveAccess(mine.person, t.now).includes(x.id)) missing("Resource"); // GAP-061: granted to this person; phase 3a: until it ends
        if (!x.file) invalid("No file has been attached to this document yet.");
        if (!ndaOk(mine!.person, ndaCurrent((await settings(t)).data, t.now), t.now)) refuse("Accept the NDA first."); // phase 3c: the version in force, not lapsed
        stamp = trustStamp(x, mine!.person, { name: a.name, email: await emailOf(d, a.id), org: mine!.acct.company }, a.tier);
      }
    }
    if (!x.file) invalid("No file has been attached to this document yet.");
    return { surface: "trust", recordId: rec.id, recordVersion: rec.version, fileId: rec.id, name: x.file!.name, path: x.file!.path, sha256: x.file!.sha256, cat: "Policy",
      onServed: (tt, as) => activity(tt, `${as === "download" ? "Downloaded" : "Viewed"} ${x.name}`), ...(stamp ? { stamp } : {}) };
  },
};
