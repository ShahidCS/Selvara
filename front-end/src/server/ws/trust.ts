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
     later receives it. */
import { createHash, createHmac } from "node:crypto";
import { DOMAIN_RE, isoDayOf, trustManageBlock, recordTitleBlock } from "@/lib/rulesWs";
import { isNdaDoc, isTrustSection, NDA_DOCS, sectionLabel, sectionsOf, visibleDocs, type TrustSection, type TrustSections } from "@/lib/trustSections";
import type { Deps } from "../types";
import { approvalsView, err, invalid, membersOf, missing, namesOf, ok, refuse, str, sweepApprovals, txt, wsRoute, governanceIn, type WsHelpers } from "./common";
import { settingOf, type Tier } from "@/lib/governance";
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
import { mailConfigured, sendMail } from "../mail";
import { companyClosing, NOT_AVAILABLE } from "../closing";
import { fileCan } from "@/lib/fileAccess";
import type { FileSurfaceDef } from "../files/routes";

export interface Resource { id: string; name: string; access: "Public" | "On request, NDA"; status: "Active"; /** phase 3b: highly sensitive (a pen-test report): view-only on the Regulated tier */ sensitive?: boolean; editedBy: string; editedById: string; approvedBy?: string; at: string; file?: { path: string; name: string; size: number; type: string; /** WS5 */ sha256?: string; scan?: ScanRecord } }
/** One viewer of an account: `key` is `u:<user id>` for a member or `e:<keyed hash of the address>` for a visitor; `email` is for display
 *  and email only. `nda`: when and by whom this viewer accepted the NDA. */
export interface Person { key: string; email: string; nda?: NdaAcceptance; /** GAP-061: the document ids granted to this person */ access?: string[];
  /** Phase 3a: when this person's grant ends (UTC ms; trust.grantDays from the latest approval). Missing on a grant from before: no end until
   *  the scheduler (job 19) gives it one. */ until?: number; /** the warning email was sent for this `until` */ warnedFor?: number }
/** Phase 3b: the file types a Regulated company's Trust Center documents may be (each is stamped when served). */
export const STAMPABLE_EXT = ["pdf", "png", "jpg", "jpeg"];
export const STAMPABLE_ONLY = "On the Regulated plan, Trust Center documents are PDF files or pictures, so every copy can be stamped for the person who opens it. Save it as a PDF and upload it again.";
/** Phase 3b (review section 13.6): the most downloads of one document under NDA per person and grant. */
export const DOWNLOAD_CAP = 5;
/** How a document under NDA is served to a person outside the company: stamped for them, at most DOWNLOAD_CAP downloads per grant (its end
 *  date names the grant); on the Regulated tier only a PDF or picture is served, and a highly sensitive document is view-only. */
export function trustStamp(x: Pick<Resource, "id" | "sensitive">, p: Person, who: StampFor, tier: Tier | undefined) {
  const key = `dl-${createHash("sha256").update(`${p.key}|${x.id}|${p.until ?? 0}`).digest("hex").slice(0, 40)}`;
  return { for: who, cap: { key, max: DOWNLOAD_CAP }, viewOnly: tier === "regulated" && !!x.sensitive, stampedOnly: tier === "regulated" };
}
/** The document ids granted to this viewer (GAP-061: per person, never the account's). */
export const personAccess = (p: Person | undefined | null): string[] => (Array.isArray(p?.access) ? p!.access : []);
/** What this viewer may open now: nothing once their grant has ended (phase 3a), even before the scheduler clears it. */
export const liveAccess = (p: Person | undefined | null, now: number): string[] => (p?.until !== undefined && p.until <= now ? [] : personAccess(p));
/** `access` holds document ids: the union of what its people were granted (display only, GAP-061); `viewers` the addresses (display).
 *  `nda`/`ndaBy` are from before F1-02 and open nothing any more. */
export interface Account { id: string; company: string; domain: string; nda: string; ndaBy?: string; viewers: string[]; people?: Person[]; access: string[]; status: "Active" | "Revoked"; revokeReason?: string }
/** `resourceId` "" with `resource` "Documents under NDA": a request that names no document; `granted`: the document ids the approver chose. */
export interface TrustRequest { id: string; who: string; whoId: string; company: string; resource: string; resourceId: string; reason: string; at: string; atMs: number; status: "Pending" | "Approved" | "Denied"; by?: string; byId?: string; note?: string; decidedAt?: string; granted?: string[] }
/** Phase 3c (review section 13.7): one version of the company's NDA. Version 0 is Selvara's standard wording, in force until the company
 *  publishes its own. Each version is kept (the record of what each person accepted). */
export interface NdaVersion { version: number; text: string; sha256: string; at: string; atMs: number; by: string; byId: string }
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
/** The NDA in force: the company's latest version, else the standard wording. */
export const ndaCurrent = (s: Pick<Settings, "nda">): NdaVersion => (Array.isArray(s.nda) && s.nda.length ? s.nda[s.nda.length - 1] : STANDARD);
export type NdaState = "accepted" | "pending" | "expired" | "new-version";
const LEGACY_NDA_MS = 365 * DAY_MS;
/** Whether this person's acceptance opens documents now: of the version in force and not lapsed. Deny by default. */
export function ndaState(p: Person | undefined | null, current: number, now: number): NdaState {
  const n = p?.nda; if (!n) return "pending";
  if ((n.version ?? 0) !== current) return "new-version";
  const until = n.until ?? (Date.parse(n.at) + LEGACY_NDA_MS || 0);
  return until > now ? "accepted" : "expired";
}
export const ndaOk = (p: Person | undefined | null, current: number, now: number) => ndaState(p, current, now) === "accepted";
/** How the NDA reads for a person: "Accepted ..." only when it opens documents (callers test that prefix). */
export function ndaLabel(p: Person | undefined | null, current: number, now: number): string {
  const st = ndaState(p, current, now); const n = p?.nda;
  if (st === "accepted") return `Accepted ${n!.at} (version ${n!.version ?? 0}${n!.until ? `, until ${isoDayOf(n!.until)}` : ""})`;
  return st === "expired" ? "Expired, to accept again" : st === "new-version" ? "New version, to accept again" : "Pending";
}
/** When an acceptance made at `now` lapses: `months` calendar months later (trust.ndaMonths). */
export function ndaUntil(now: number, months: number): number { const x = new Date(now); x.setUTCMonth(x.getUTCMonth() + months); return x.getTime(); }
/** Records this person's acceptance of the version in force. `version` is the version they read: a different one is refused (409), so
 *  nobody accepts wording they were not shown. A valid acceptance of the same version is refused too. */
export function acceptNda(p: Person, cur: NdaVersion, version: unknown, now: number, months: number, by: string): { refused?: string; status?: number } {
  if (Number(version) !== cur.version || !Number.isInteger(Number(version))) return { refused: "The NDA changed since you opened the page. Read the current version, then accept it.", status: 409 };
  if (ndaOk(p, cur.version, now)) return { refused: "You already accepted the NDA.", status: 400 };
  p.nda = { at: isoDayOf(now), by, version: cur.version, sha256: cur.sha256, atMs: now, until: ndaUntil(now, months) };
  return {};
}
export interface Settings { /** phase 3c: the company's NDA versions, oldest first */ nda?: NdaVersion[]; chatbot: boolean; blocked: { domain: string; by: string; at: string }[]; unblocked: Record<string, string>; publicPage?: { on: boolean; name: string; ref: string; since: string; by: string }; sections?: Partial<TrustSections> }
export interface Chat { id: string; at: string; atMs: number; who: string; whoId: string; q: string; a: string; answered: boolean }
export const TRUST_KINDS = ["trust.publish", "trust.public-page", "trust.section-controls"];
export const NEEDS_PERSON = "Thanks — this one needs a person. Your question was passed to the security team, who will reply to you.";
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
  documents?: { id: string; name: string; access: string; file: boolean; open: boolean }[]; ndaCount?: number;
}
/** What a person outside the company sees: only the published sections (a hidden one is not in the result at all), public documents, and
 *  documents under NDA by name only once granted to this viewer (`key`; null for anyone not on an account, and for an admin's preview). */
export async function pageView(d: Deps, t: WsTx, key: string | null) {
  const s = (await settings(t)).data; const sec = sectionsOf(s.sections);
  const docs = (await t.list<Resource>("trust-resource")).map((x) => x.data);
  const mine = key ? accountFor(await accountsOf(d, t), key) : null; const granted = new Set(liveAccess(mine?.person, t.now)); // GAP-061: this viewer's own; phase 3a: until it ends
  const cur = ndaCurrent(s); const ndaIn = ndaOk(mine?.person, cur.version, t.now); // phase 3c: of the version in force, not lapsed
  const view: PageView = { chatbot: s.chatbot };
  if (sec.faq) view.faq = await publicAnswers(t, s);
  if (sec.subprocessors) view.subprocessors = (await t.list<Vendor>("vendor")).map((x) => x.data).filter((v) => v.data && v.gate === "Approved").map((v) => ({ name: v.name, purpose: v.cat }));
  if (sec.updates) view.updates = docs.filter((r) => r.access === "Public").sort((x, y) => y.at.localeCompare(x.at)).slice(0, 5).map((r) => ({ at: r.at, title: `${r.name} published` }));
  if (sec.controls) {
    const byDomain = new Map<string, { n: number; pass: number }>();
    for (const c of (await t.list<Control>("control")).map((x) => x.data)) { const k = byDomain.get(c.domain) ?? { n: 0, pass: 0 }; k.n++; if (c.status === "Pass") k.pass++; byDomain.set(c.domain, k); }
    view.controls = [...byDomain.entries()].map(([k, v]) => [k, v.pass === v.n ? "Pass" : "In review"]);
  }
  if (sec.documents) {
    const v = visibleDocs(docs, (x) => granted.has(x.id));
    view.documents = v.listed.map((x) => ({ id: x.id, name: x.name, access: x.access, file: !!x.file, open: !isNdaDoc(x.access) || ndaIn }));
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
  const nda = { version: cur.version, text: cur.text, state: ndaState(mine?.person, cur.version, t.now), label: ndaLabel(mine?.person, cur.version, t.now) };
  return { view, sections: sec, mine, granted: [...granted].map(nameOf).filter(Boolean), requestLabel, docs, nda };
}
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
  rec.data.access = "Public"; rec.data.approvedBy = by; await t.update("trust-resource", rec.id, rec.data, rec.version);
  await history(t, `${rec.data.name} made public (approved by ${by})`);
  await t.audit("trust.visibility.changed", `${rec.data.name} → Public (approved by ${by}; requested by ${a.requestedByName})`, "Policy");
  await tellMembers(t, rec.data.name);
} });
/** GAP-062: members who subscribed to updates in the workspace (Viewer and Vendor roles, who see the page there) get an in-app notice when a
 *  document becomes public, while the page shows documents (visitors on the public page are emailed instead: server/trustpublic.ts). The
 *  members' subscriptions are read a batch at a time; the number told is audited (never who). */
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

export function trustRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);
  /** `company`: the company (name and code) is read before the unit of work (connGuard.ts) and passed in as `co`. */
  const admin = (fn: (d: Deps, t: WsTx, b: Record<string, unknown>, p: string[], a: Actor, co: Company | null) => Promise<unknown>, opts: { company?: boolean } = {}) => wsRoute(h, "trust", async (d, r, c) => {
    refuse(trustManageBlock(c.actor.role));
    const co = opts.company ? (await d.dir.companiesOf(c.actor.id)).find((m) => m.company.id === c.actor.tenantId)?.company ?? null : null;
    return tx(d, c, async (t) => { await sweepApprovals(t, TRUST_KINDS); return ok((await fn(d, t, r.body, r.path, c.actor, co)) ?? { ok: true }); });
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
    const pv = await pageView(d, t, preview ? null : memberKey(a.id)); const { view } = pv;
    return {
      company, ...view, ...(view.subprocessors ? { subprocessors: view.subprocessors.map((x) => ({ ...x, region: "—" })) } : {}),
      account: pv.mine ? { company: pv.mine.acct.company, nda: pv.nda.label, access: pv.granted } : null,
      ndaTerms: { version: pv.nda.version, text: pv.nda.text },
      myRequests: preview ? [] : (await t.list<TrustRequest>("trust-request")).map((x) => x.data).filter((x) => x.whoId === a.id).map((x) => ({ resource: pv.requestLabel(x), status: x.status, at: x.at })),
      subscribed: !!(await t.get("trust-sub", a.id)),
    };
  }
  const data = wsRoute(h, "trust", async (d, _r, c) => {
    if (!trustManageBlock(c.actor.role)) await (await import("../trustpublic")).drainOutbox(d, c.actor.tenantId, 5_000).catch(() => undefined); // update emails still waiting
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
    if (trustManageBlock(c.actor.role)) { const seen = new Set((pub.documents ?? []).map((x) => x.id)); return { resources: resources.filter((x) => seen.has(x.id)).map((x) => ({ id: x.id, name: x.name, access: x.access, status: x.status, file: x.file ? { name: x.file.name } : undefined })), public: pub, filesConfigured: false }; }
    const s = (await settings(t)).data; const cur = ndaCurrent(s);
    const reqs = (await t.list<TrustRequest>("trust-request")).map((x) => x.data);
    const nameOf = (id: string) => resources.find((x) => x.id === id)?.name ?? "";
    const grantText = (q: TrustRequest) => (q.granted?.length ? `${q.resource}: ${q.granted.map(nameOf).filter(Boolean).join(", ")}` : q.resource);
    return {
      resources, public: pub, filesConfigured: d.files.configured, uploadMax: uploadLimitBytes(await uploadLimitMb(t)),
      accounts: (await accountsOf(d, t)).map(({ data: a }) => {
        const people = (a.people ?? []).map((p) => ({ email: p.email, nda: ndaLabel(p, cur.version, t.now), access: personAccess(p).map(nameOf).filter(Boolean), ...(p.until !== undefined ? { until: isoDayOf(p.until) } : {}) })); const n = people.filter((p) => p.nda.startsWith("Accepted")).length;
        return { id: a.id, company: a.company, domain: a.domain, status: a.status, revokeReason: a.revokeReason, viewers: people.map((p) => p.email), people,
          nda: n ? `Accepted by ${n} of ${people.length}` : "Pending", access: a.access.map(nameOf).filter(Boolean), accessIds: a.access };
      }),
      requests: reqs.filter((x) => x.status === "Pending").reverse(),
      decisions: reqs.filter((x) => x.status !== "Pending").reverse().map((x) => ({ at: x.decidedAt ?? x.at, who: x.who, resource: grantText(x), decision: x.status, by: x.by ?? "", note: x.note ?? "" })),
      blocked: s.blocked.map((b) => b.domain), chatbot: s.chatbot,
      nda: { version: cur.version, text: cur.text, sha256: cur.sha256, at: cur.at, by: cur.by, versions: (s.nda ?? []).map((x) => ({ version: x.version, at: x.at, by: x.by, sha256: x.sha256 })).reverse() },
      publicPage: { on: !!s.publicPage?.on, ref: s.publicPage?.ref ?? "", since: s.publicPage?.since ?? "", by: s.publicPage?.by ?? "", pending: pending.find((a) => a.kind === "trust.public-page")?.id ?? null, mail: mailConfigured(d) },
      sections: sectionsOf(s.sections), sectionsPending: pending.find((a) => a.kind === "trust.section-controls")?.id ?? null,
      chats: (await t.list<Chat>("trust-chat")).map((x) => x.data).reverse().slice(0, 200).map((x) => ({ at: x.at, who: x.who, q: x.q, a: x.a })),
      subscribers: (await t.list("trust-sub")).length,
      activity: (await t.list<{ at: string; who: string; what: string }>("trust-activity")).map((x) => x.data).reverse().slice(0, 50),
      modeHist: (await t.list<{ at: string; who: string; change: string }>("trust-history")).map((x) => x.data).reverse().slice(0, 50),
      approvals: await approvalsView(t, TRUST_KINDS, names),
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
        if (p) { fresh = !p.nda; p.email = q.who; p.access = [...new Set([...liveAccess(p, t.now), ...grant.ids])]; p.until = until; delete p.warnedFor; } else people.push({ key, email: q.who, access: [...grant.ids], until });
        a.people = people; a.access = [...new Set(people.flatMap(personAccess))]; a.viewers = people.map((x) => x.email); await t.update("trust-account", acc.id, a, acc.version);
      } else {
        const id = `TA-${await t.next("trust-account", 0)}`;
        await t.insert("trust-account", id, { id, company: q.company, domain: domainOf(q.who), nda: "Pending", viewers: [q.who], people: [{ key, email: q.who, access: [...grant.ids], until }], access: grant.ids, status: "Active" } satisfies Account);
      }
      const names = grant.names.join(", ");
      await t.audit("trust.access.approved", `${q.id}: ${q.company} → ${names}, granted to the requester only, until ${isoDayOf(until)}`, "Policy");
      await t.notify(q.whoId, `Your request for ${q.resource} was approved: ${names}, until ${isoDayOf(until)}.${fresh ? " Accept the NDA on the Trust Center to open them." : ""}`);
      return { who: q.who, visitor: !q.whoId, resource: names, page: (await settings(t)).data.publicPage };
    });
    if (out === "blocked") return err(403, "Blocked domain: this request cannot be approved.");
    // a visitor without an account has no bell: they are told by email
    if (out.visitor && out.page) await sendMail(d, out.who, { t: "trust-decided", company: out.page.name, resource: out.resource, approved: true, note: "", link: `${d.site.origin}/trust/${out.page.ref}` }, { tenantId: me.tenantId, actor: me.name, ip: r.ip });
    return ok({ ok: true });
  });
  const deny = wsRoute(h, "trust", async (d, r, c) => {
    refuse(trustManageBlock(c.actor.role));
    const out = await tx(d, c, async (t) => denyIn(t, r.body, r.path, c.actor));
    // after the decision committed: a visitor without an account is told by email
    if (out.mailTo && out.page) await sendMail(d, out.mailTo, { t: "trust-decided", company: out.page.name, resource: out.resource, approved: false, note: out.note, link: `${d.site.origin}/trust/${out.page.ref}` }, { tenantId: c.actor.tenantId, actor: c.actor.name, ip: r.ip });
    return ok({ ok: true });
  });
  async function denyIn(t: WsTx, b: Record<string, unknown>, p: string[], me: Actor) {
    const rec = (await t.get<TrustRequest>("trust-request", str(p[3], 20))) ?? missing("Request"); const q = rec.data;
    if (q.status !== "Pending") invalid("This request was already decided.");
    const note = txt(b.note, 300);
    q.status = "Denied"; q.by = me.name; q.byId = me.id; q.note = note; q.decidedAt = isoDayOf(t.now); await t.update("trust-request", rec.id, q, rec.version);
    await t.audit("trust.access.denied", `${q.id}: ${q.company} → ${q.resource}${note ? `; note: ${note}` : ""}`, "Policy");
    await t.notify(q.whoId, `Your request for ${q.resource} was declined${note ? `: ${note}` : "."}`);
    return { mailTo: q.whoId ? "" : q.who, page: (await settings(t)).data.publicPage, resource: q.resource, note };
  }
  const revoke = admin(async (_d, t, b, p) => {
    const rec = (await t.get<Account>("trust-account", str(p[3], 20))) ?? missing("Account"); const a = rec.data;
    if (a.status === "Revoked") invalid("Access is already revoked.");
    const reason = txt(b.reason, 300); if (reason.length < 10) invalid("Give a reason of at least 10 characters.");
    a.status = "Revoked"; a.viewers = []; a.people = []; a.access = []; a.revokeReason = reason; await t.update("trust-account", rec.id, a, rec.version);
    await t.audit("trust.account.revoked", `${a.company}; reason: ${reason}`, "Policy");
    return a;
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
  const publicPage = admin(async (_d, t, b, _p, me, co) => {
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
    await t.request({ kind: "trust.public-page", title: `Turn on the public Trust Center page (/trust/${co!.ref})`, subject: "public-page", payload: { name: co!.name, ref: co!.ref }, needs: 1, approverRoles: ["admin", "owner"], forbid: [me.id], ttlMs: 24 * 3600_000 });
    await t.audit("trust.public_page.requested", `/trust/${co!.ref}`, "Policy");
    return { on: false, pending: true };
  }, { company: true });
  /** What visitors can see: hiding any section, or showing one, is immediate, except showing the live control status, which a second admin
   *  or owner approves (four-eyes `trust.section-controls`, the requester can never approve it). Every change is audited and in the history. */
  const sections = admin(async (_d, t, b, _p, me) => {
    const k: TrustSection = isTrustSection(b.section) ? b.section : invalid("Choose a section of the page.");
    const on = b.on === true; const rec = await settings(t); const cur = sectionsOf(rec.data.sections); const label = sectionLabel(k);
    if (k === "controls" && on && (await pendingOf(t, ["trust.section-controls"])).length) invalid("Showing the live control status is already awaiting approval.");
    if (cur[k] === on) invalid(`${label} is already ${on ? "shown" : "hidden"}.`);
    if (k === "controls" && on) {
      await t.request({ kind: "trust.section-controls", title: "Show the live control status on the Trust Center", subject: "section-controls", payload: { section: "controls" }, needs: 1, approverRoles: ["admin", "owner"], forbid: [me.id], ttlMs: 24 * 3600_000 });
      await t.audit("trust.section.requested", `${label} → shown`, "Policy");
      await history(t, `Asked to show ${label.toLowerCase()} to visitors (needs a second admin or owner)`);
      return { section: k, on: false, pending: true };
    }
    rec.data.sections = { ...cur, [k]: on }; await t.update("trust-settings", rec.id, rec.data, rec.version);
    await t.audit("trust.section.changed", `${label} → ${on ? "shown" : "hidden"}`, "Policy");
    await history(t, `${label} ${on ? "shown to" : "hidden from"} visitors`);
    return { section: k, on, pending: false };
  });
  const chatbot = admin(async (_d, t, b) => {
    const on = b.enabled === true; const rec = await settings(t); rec.data.chatbot = on; await t.update("trust-settings", rec.id, rec.data, rec.version);
    await t.audit(on ? "trust.chatbot.enabled" : "trust.chatbot.disabled", "Trust Center chatbot", "Policy");
    return on;
  });
  const publish = admin(async (_d, t, b, _p, me) => {
    const name = txt(b.name, 160); if (!name) invalid("Resource name is required."); { const bad = recordTitleBlock("Document name", name); if (bad) invalid(bad); }
    if ((await t.list<Resource>("trust-resource")).some((x) => x.data.name.toLowerCase() === name.toLowerCase())) invalid("A document with this name is already listed.");
    const id = `TRS-${await t.next("trust-resource", 0)}`; const wantsPublic = b.access === "Public";
    await t.insert("trust-resource", id, { id, name, access: "On request, NDA", status: "Active", editedBy: me.name, editedById: me.id, at: isoDayOf(t.now) } satisfies Resource);
    if (wantsPublic) {
      await t.request({ kind: "trust.publish", title: `Publish "${name.slice(0, 100)}" publicly`, subject: id, payload: { resourceId: id, mode: "new" }, needs: 1, approverRoles: ["admin", "owner"], forbid: [me.id], ttlMs: 24 * 3600_000 });
      await t.audit("trust.resource.publish_requested", `${name} (public)`, "Policy", false, { record: { kind: "trust-resource", id } });
    } else { await t.audit("trust.resource.published", name, "Policy"); await history(t, `${name} published on request, NDA`); }
    return { name, pending: wantsPublic, id };
  });
  const visibility = admin(async (_d, t, _b, p, me) => {
    const rec = (await t.get<Resource>("trust-resource", str(p[3], 20))) ?? missing("Resource"); const x = rec.data;
    if (x.access === "Public") {
      x.access = "On request, NDA"; x.editedBy = me.name; x.editedById = me.id; await t.update("trust-resource", rec.id, x, rec.version);
      await t.audit("trust.visibility.changed", `${x.name} → On request, NDA`, "Policy"); await history(t, `${x.name} made private`);
      return { name: x.name, access: x.access, pending: false };
    }
    if ((await pendingOf(t, TRUST_KINDS)).some((a) => a.payload.resourceId === x.id)) invalid("Publishing is already awaiting approval.");
    await t.request({ kind: "trust.publish", title: `Make "${x.name.slice(0, 100)}" public`, subject: x.id, payload: { resourceId: x.id, mode: "toggle" }, needs: 1, approverRoles: ["admin", "owner"],
      forbid: [x.editedById], ttlMs: 24 * 3600_000 });
    await t.audit("trust.visibility.publish_requested", x.name, "Policy", false, { record: { kind: "trust-resource", id: x.id } });
    return { name: x.name, access: x.access, pending: true };
  });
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
      const wasPublic = x.access === "Public"; if (wasPublic) { x.access = "On request, NDA"; delete x.approvedBy; } // a new file is approved again before it is public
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
    await t.insert("trust-request", id, { id, who: em, whoId: me.id, company: labelOf(em), resource: NDA_DOCS, resourceId: "", reason, at: isoDayOf(t.now), atMs: t.now, status: "Pending" } satisfies TrustRequest);
    await t.audit("trust.access.requested", `${id}: ${NDA_DOCS}`, "Policy");
    return { queued: true };
  });
  /** Each viewer accepts the NDA for themselves; it never covers a colleague. */
  /** Phase 3c: of the version they read (`version`), lapsing after trust.ndaMonths; a new version asks everyone again. */
  const nda = wsRoute(h, "trust", async (d, r, c) => {
    const me = c.actor; if (trustManageBlock(me.role) && (c.a.closing || (await companyClosing(d, me.tenantId)))) refuse(NOT_AVAILABLE);
    const months = settingOf<number>(await governanceIn(d, me), "trust.ndaMonths"); // read before the unit of work (connGuard.ts)
    return tx(d, c, async (t) => {
      const mine = accountFor(await accountsOf(d, t), memberKey(me.id));
      if (!mine) invalid("You have no Trust Center access yet. Request documents first.");
      const cur = ndaCurrent((await settings(t)).data);
      const out = acceptNda(mine!.person, cur, r.body.version, t.now, months, me.name); if (out.refused) throw new WsRefused(out.refused, out.status!);
      await t.update("trust-account", mine!.rec.id, mine!.acct, mine!.rec.version);
      await t.audit("trust.nda.accepted", `${mine!.acct.company} by ${me.name}: version ${cur.version} (sha256 ${cur.sha256.slice(0, 16)}), until ${isoDayOf(mine!.person.nda!.until!)}`, "Policy");
      return ok({ ok: true });
    });
  });
  /** Phase 3c: an admin or owner publishes a new version of the company's NDA. Every acceptance of an earlier version stops opening
   *  documents: each viewer reads and accepts the new one. Earlier versions are kept (what each person accepted). */
  const ndaTerms = admin(async (_d, t, b, _p, me) => {
    const text = typeof b.text === "string" ? b.text.replace(/\r\n?/g, "\n").trim() : "";
    if (text.length < NDA_TEXT_MIN || text.length > NDA_TEXT_MAX) invalid(`The NDA needs ${NDA_TEXT_MIN} to ${NDA_TEXT_MAX.toLocaleString("en-GB")} characters.`);
    const rec = await settings(t); const s = rec.data; const cur = ndaCurrent(s);
    if (text === cur.text) invalid("That is the version in force already.");
    const versions = Array.isArray(s.nda) ? s.nda : [];
    if (versions.length >= NDA_VERSIONS_MAX) invalid(`At most ${NDA_VERSIONS_MAX} versions are kept. Contact support.`);
    const v: NdaVersion = { version: cur.version + 1, text, sha256: sha(text), at: isoDayOf(t.now), atMs: t.now, by: me.name, byId: me.id };
    s.nda = [...versions, v]; await t.update("trust-settings", rec.id, s, rec.version);
    await t.audit("trust.nda.version.published", `version ${v.version} (sha256 ${v.sha256.slice(0, 16)}); acceptances of version ${cur.version} no longer open documents`, "Policy");
    await history(t, `NDA version ${v.version} published`);
    return { version: v.version };
  });
  const subscribe = visitor(async (d, t, _b, _p, me) => {
    if (await t.get("trust-sub", me.id)) invalid("You are already subscribed.");
    await t.insert("trust-sub", me.id, { userId: me.id, at: isoDayOf(t.now) });
    await t.audit("trust.subscribed", me.name, "Policy");
    return { ok: true };
  });
  /** GAP-062: a member stops their own subscription to updates. */
  const unsubscribe = visitor(async (_d, t, _b, _p, me) => {
    const rec = await t.get("trust-sub", me.id); if (!rec) invalid("You are not subscribed.");
    await t.remove("trust-sub", rec!.id, rec!.version);
    await t.audit("trust.unsubscribed", me.name, "Policy");
    return { ok: true };
  });
  const ask = visitor(async (_d, t, b, _p, me) => {
    const q = txt(b.q, 1000); if (!q) invalid("Enter a question first");
    // paging phase 1b: the person's questions of the last hour are counted (questions are never pruned)
    if ((await t.count("trust-chat", { whoId: me.id, atMs: { gt: t.now - 3600_000 } })) >= 20) invalid("Too many questions. Please wait an hour before asking again.");
    const cfg = (await settings(t)).data; const ans = cfg.chatbot ? botAnswer(q, await publicAnswers(t, cfg)) : null;
    const id = `TC-${await t.next("trust-chat", 0)}`;
    await t.insert("trust-chat", id, { id, at: isoDayOf(t.now), atMs: t.now, who: me.name, whoId: me.id, q, a: ans ?? NEEDS_PERSON, answered: !!ans } satisfies Chat);
    await t.audit("trust.question.asked", q.slice(0, 60), "Policy");
    return { ans, reply: ans ?? NEEDS_PERSON };
  });

  return {
    "GET ws/data/trust": data,
    "POST ws/trust/requests/:id/approve": approve, "POST ws/trust/requests/:id/deny": deny, "POST ws/trust/accounts/:id/revoke": revoke,
    "POST ws/trust/blocked-domains": block, "POST ws/trust/blocked-domains/:domain/delete": unblock, "POST ws/trust/chatbot": chatbot, "POST ws/trust/public-page": publicPage, "POST ws/trust/sections": sections,
    "POST ws/trust/resources": publish, "POST ws/trust/resources/:id/visibility": visibility, "POST ws/trust/resources/:id/sensitivity": sensitivity, "POST ws/trust/resources/:id/file": upload,
    "POST ws/trust/access-requests": requestAccess, "POST ws/trust/nda": nda, "POST ws/trust/nda-terms": ndaTerms, "POST ws/trust/subscriptions": subscribe, "POST ws/trust/subscriptions/cancel": unsubscribe, "POST ws/trust/questions": ask,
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
        if (!ndaOk(mine!.person, ndaCurrent((await settings(t)).data).version, t.now)) refuse("Accept the NDA first."); // phase 3c: the version in force, not lapsed
        stamp = trustStamp(x, mine!.person, { name: a.name, email: await emailOf(d, a.id), org: mine!.acct.company }, a.tier);
      }
    }
    if (!x.file) invalid("No file has been attached to this document yet.");
    return { surface: "trust", recordId: rec.id, recordVersion: rec.version, fileId: rec.id, name: x.file!.name, path: x.file!.path, sha256: x.file!.sha256, cat: "Policy",
      onServed: (tt, as) => activity(tt, `${as === "download" ? "Downloaded" : "Viewed"} ${x.name}`), ...(stamp ? { stamp } : {}) };
  },
};
