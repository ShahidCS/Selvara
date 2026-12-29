/* What a company's Trust Center shows to people outside it (security fix F1-02). Shared by the server (server/ws/trust.ts,
   server/trustpublic.ts) and the demonstration (features/trust), so both decide the same way. The server is the control: it leaves a
   hidden section out of the page entirely.
   - Sections: each one is published or not by the company. Missing settings (companies from before this fix) publish everything except
     the live control status, which the company turns on itself, with a second admin's or owner's approval.
   - Documents: Public documents are listed by name. Documents under NDA are counted, never named, until they are granted to the person
     looking (their company's account, which they are a viewer of). */
/** The newest five public documents of the page's Updates: a document is listed with the day it was published. One published before that day
 *  was recorded is listed as added, with the day it was added: no publication day is made up for it. */
export const recentUpdates = (docs: readonly { name: string; access: string; at?: string; publishedAt?: string }[]): { at: string; title: string }[] =>
  docs.filter((x) => x.access === "Public" && (x.publishedAt ?? x.at)).map((x) => ({ key: x.publishedAt ?? x.at!, title: `${x.name} ${x.publishedAt ? "published" : "added"}` }))
    .sort((a, b) => b.key.localeCompare(a.key)).slice(0, 5).map((x) => ({ at: x.key.slice(0, 10), title: x.title }));
export type TrustSection = "faq" | "subprocessors" | "updates" | "controls" | "documents";
export type TrustSections = Record<TrustSection, boolean>;
export const TRUST_SECTIONS: { key: TrustSection; label: string; hint: string }[] = [
  { key: "documents", label: "Documents", hint: "Public documents by name, and how many documents are under NDA (their names stay hidden until granted)." },
  { key: "faq", label: "Frequently asked questions", hint: "Library answers made public. While hidden, the chatbot does not answer from them either." },
  { key: "subprocessors", label: "Sub-processors", hint: "Vendors that process customer data and whose gate is approved, or is being approved again after a raise to Critical." },
  { key: "updates", label: "Updates", hint: "Your last five public documents, newest first." },
  { key: "controls", label: "Live control status", hint: "Pass or In review per control domain, computed live. Turning it on needs a second admin or owner." },
];
/** The sections a company publishes; anything missing takes the default (all on, except the live control status). */
export function sectionsOf(s?: Partial<Record<string, unknown>> | null): TrustSections {
  return { faq: s?.faq !== false, subprocessors: s?.subprocessors !== false, updates: s?.updates !== false, documents: s?.documents !== false, controls: s?.controls === true };
}
export const isTrustSection = (k: unknown): k is TrustSection => typeof k === "string" && TRUST_SECTIONS.some((x) => x.key === k);
export const sectionLabel = (k: TrustSection) => TRUST_SECTIONS.find((x) => x.key === k)?.label ?? k;
/** What a request that names no document asks for, and how documents under NDA are shown before they are granted. */
export const NDA_DOCS = "Documents under NDA";
export const isNdaDoc = (access: string) => access !== "Public";
/** Whether a person's request for documents under NDA waits for a decision (one at a time; a holder may ask again to keep their access). */
export const ndaAsked = (requests: { resource: string; status: string }[]) => requests.some((r) => r.resource === NDA_DOCS && r.status === "Pending");
export const ndaCountText = (n: number) => `${n} document${n === 1 ? "" : "s"} under NDA`;
/** The documents a person may see by name: public ones, and those under NDA granted to them (`granted` holds their references). */
export function visibleDocs<T extends { access: string }>(docs: T[], granted: (d: T) => boolean): { listed: T[]; ndaHidden: number } {
  const listed = docs.filter((d) => !isNdaDoc(d.access) || granted(d));
  return { listed, ndaHidden: docs.length - listed.length };
}

/* ---------- making a document public ---------- */
/** Shown when a document without a file is asked to be made public (or its publication is approved): the file comes first. */
export const NEEDS_FILE = "Attach the document's file first, then ask to make it public.";
export const publishBlock = (hasFile: boolean): string | null => (hasFile ? null : NEEDS_FILE);

/* ---------- a question without a published answer ---------- */
/** Whether documents under NDA can be asked for on the page: its Documents section is shown, one is listed, and the person is known or can
 *  confirm an address (`mail`). */
export const canAskDocs = (o: { shown: boolean; nda: boolean; known: boolean; mail: boolean }) => o.shown && o.nda && (o.known || o.mail);
/** What the person who asked is told: nobody replies here, and what to do instead (`documents`: documents under NDA can be
 *  asked for on the page, canAskDocs; `known`: they are signed in or confirmed their email address). */
export const noAnswerText = (o: { documents: boolean; known: boolean }) => `There is no published answer to this question, and nobody replies to questions here. ${
  o.documents ? `${o.known ? "Request" : "Confirm your email address, then request"} the documents you need, or ask your contact at the company.` : "Ask your contact at the company."}`;

/* ---------- who asks for documents under NDA (BP-038) ---------- */
/** How the person asking stands to the company. */
export const RELATIONSHIPS = [{ id: "customer", label: "Customer" }, { id: "prospect", label: "Prospect" }, { id: "partner", label: "Partner" }, { id: "other", label: "Other" }] as const;
export type Relationship = (typeof RELATIONSHIPS)[number]["id"];
/** What a visitor says about themselves. Only the email address is checked (by a code); the rest is what they stated. */
export interface StatedIdentity { name?: string; org?: string; relationship?: Relationship }
export const NOT_GIVEN = "Not given";
export const STATED_MAX = 120;
/** A stated name or company as shown: "Not given" on a record from before it was asked for. */
export const statedText = (v: unknown): string => (typeof v === "string" && v.trim() ? v : NOT_GIVEN);
export const relationshipLabel = (v: unknown): string => RELATIONSHIPS.find((x) => x.id === v)?.label ?? NOT_GIVEN;
/** The full name, company and relationship a request must carry, or why they are refused. */
export function statedIdentity(b: { name?: unknown; company?: unknown; relationship?: unknown }): { error: string } | Required<StatedIdentity> {
  const one = (v: unknown) => (typeof v === "string" ? v.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim() : "");
  const name = one(b.name), org = one(b.company);
  if (name.length < 2 || !/\p{L}/u.test(name)) return { error: "Enter your full name." };
  if (org.length < 2 || !/[\p{L}\p{N}]/u.test(org)) return { error: "Enter your company's name." };
  if (name.length > STATED_MAX || org.length > STATED_MAX) return { error: `Names can be at most ${STATED_MAX} characters.` };
  const rel = RELATIONSHIPS.find((x) => x.id === b.relationship); if (!rel) return { error: "Choose your relationship with the company." };
  return { name, org, relationship: rel.id };
}

/* ---------- the company's own privacy notice link (BP-022) ---------- */
export const PRIVACY_URL_MAX = 300;
/** The company's privacy notice address, checked: https only, a public host name, no sign-in details in it. "" removes the link. */
export function privacyLink(v: unknown): { error: string } | { url: string } {
  const raw = typeof v === "string" ? v.trim() : ""; if (!raw) return { url: "" };
  const error = "Enter a full web address that starts with https://, such as https://example.com/privacy.";
  if (raw.length > PRIVACY_URL_MAX) return { error: `The address can be at most ${PRIVACY_URL_MAX} characters.` };
  if (/[\s\p{Cc}<>"'\\]/u.test(raw) || !/^https:\/\//i.test(raw)) return { error };
  let u: URL; try { u = new URL(raw); } catch { return { error }; }
  if (u.protocol !== "https:" || u.username || u.password || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/i.test(u.hostname)) return { error };
  return { url: u.href };
}
/** What an older or damaged setting shows: the link only when it is still valid. */
export const privacyHref = (v: unknown): string => { const r = privacyLink(v); return "url" in r ? r.url : ""; };

/* ---------- a new version of the NDA (BP-035) ---------- */
/** How far ahead an approved version may start. */
export const NDA_START_MAX_DAYS = 365;
/** The day a new version starts ("" or missing: when it is approved), as UTC midnight, or why it is refused. */
export function ndaStart(v: unknown, now: number): { error: string } | { starts: number | null } {
  if (v === undefined || v === null || v === "") return { starts: null };
  const s = String(v); const ms = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : NaN;
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== s) return { error: "Choose a valid start date." };
  if (ms <= now) return { error: "Choose a start date after today, or leave it empty to start when it is approved." };
  if (ms > now + NDA_START_MAX_DAYS * 86_400_000) return { error: `Choose a start date within ${NDA_START_MAX_DAYS} days.` };
  return { starts: ms };
}
