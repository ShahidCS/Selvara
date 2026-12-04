/* A company's Record of Processing Activities (GDPR Article 30), kept in the app (GAP-072, owner decision 13; CONTROLS PRIV-03; SOD_MATRIX
   section 21). The rules the server (server/ws/ropa.ts) and the screen share. Pure: no storage, no browser.
   - Company admins keep the register. An activity starts as a draft (blank, or copied from the reference template below); a draft becomes the
     version in force only when a different company admin approves it (four-eyes `ropa.version`): never a person who edited that draft.
     Retiring an activity in force is approved the same way (`ropa.retire`). Every approved version is kept.
   - The reference template is the product's own list of what the app processes (src/data/platform.json ROPA), without the platform's own
     activities. It is a starting point to adapt, never the company's register: the DPO owns that.
   This is draft compliance content for qualified review (organisation rule: compliance outputs are drafts). */
import plat from "@/data/platform.json";

/** The Article 30(1) fields of an activity, in the order the screen and the export show them. */
export const ROPA_FIELDS = [
  { key: "name", label: "Activity", max: 120, min: 3 },
  { key: "purpose", label: "Purpose", max: 600, min: 3 },
  { key: "basis", label: "Lawful basis", max: 300, min: 3 },
  { key: "subjects", label: "Data subjects", max: 300, min: 3 },
  { key: "data", label: "Personal data categories", max: 600, min: 3 },
  { key: "recipients", label: "Recipients", max: 400, min: 1 },
  { key: "transfers", label: "Transfers outside the EEA and safeguards", max: 400, min: 1 },
  { key: "retention", label: "Retention", max: 300, min: 3 },
  { key: "tom", label: "Security measures (Art. 32)", max: 600, min: 3 },
] as const;
export type RopaKey = (typeof ROPA_FIELDS)[number]["key"];
export type RopaFields = Record<RopaKey, string>;

/** At most this many activities not retired per company. */
export const ROPA_MAX = 200;
/** A version in force is due for review this many months after its approval. */
export const ROPA_REVIEW_MONTHS = 12;
/** How long a request waits for a second company admin. */
export const ROPA_APPROVAL_TTL_H = 72;
/** The change note a request carries: what changed and why (or "reviewed, no change"). */
export const ROPA_NOTE_MIN = 10; export const ROPA_NOTE_MAX = 300;
/** The four-eyes kinds. */
export const ROPA_VERSION_KIND = "ropa.version"; export const ROPA_RETIRE_KIND = "ropa.retire";
export const ROPA_KINDS = [ROPA_VERSION_KIND, ROPA_RETIRE_KIND];

export const ROPA_NO_SECOND = "No other company admin can approve this. Invite a second company admin first.";
export const ROPA_WAITING = "This activity has a request waiting for approval. Withdraw it under RoPA approvals to change the activity.";

/** The reference template: the product's activities a company may adopt (its platform-only activities left out). */
export interface RopaTemplate extends RopaFields { id: string }
export const ROPA_TEMPLATE: readonly RopaTemplate[] = (plat.ROPA as (RopaFields & { id: string; scope: string })[])
  .filter((p) => p.scope !== "platform")
  .map((p) => ({ id: p.id, ...pick(p) }));
export const ropaTemplateOf = (id: string) => ROPA_TEMPLATE.find((p) => p.id === id) ?? null;

function pick(o: Record<string, unknown>): RopaFields {
  return Object.fromEntries(ROPA_FIELDS.map((f) => [f.key, String(o[f.key] ?? "").trim()])) as RopaFields;
}
/** The fields of a body, each trimmed and cut to its length (the server stores nothing else). */
export function ropaFieldsOf(body: unknown): RopaFields {
  const o = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  return Object.fromEntries(ROPA_FIELDS.map((f) => [f.key, String(o[f.key] ?? "").trim().slice(0, f.max + 1)])) as RopaFields;
}
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Why these fields can't be saved (null: they can). Line breaks are allowed in the longer fields, never in the activity's name. */
export function ropaFieldsBlock(f: RopaFields): string | null {
  for (const d of ROPA_FIELDS) {
    const v = f[d.key] ?? "";
    if (v.length < d.min) return d.min === 1 ? `${d.label}: write "None" if there are none.` : `${d.label}: at least ${d.min} characters.`;
    if (v.length > d.max) return `${d.label}: at most ${d.max} characters.`;
    if (CONTROL.test(v) || (d.key === "name" && /[\r\n]/.test(v))) return `${d.label} can't contain control characters${d.key === "name" ? " or line breaks" : ""}.`;
  }
  return null;
}
/** The labels of the fields that differ (and "Owner" when the owner changes). */
export function ropaChanges(from: RopaFields | null, to: RopaFields, ownerFrom?: string | null, ownerTo?: string | null): string[] {
  const out: string[] = ROPA_FIELDS.filter((d) => (from?.[d.key] ?? "") !== to[d.key]).map((d) => d.label);
  if ((ownerFrom ?? null) !== (ownerTo ?? null)) out.push("Owner");
  return out;
}
export const sameRopaFields = (a: RopaFields, b: RopaFields) => ROPA_FIELDS.every((d) => a[d.key] === b[d.key]);
/** The change note a request needs. */
export const ropaNoteBlock = (note: string): string | null =>
  note.trim().length < ROPA_NOTE_MIN ? `Say what changed and why, in at least ${ROPA_NOTE_MIN} characters (for a review with no change, say so).`
    : note.trim().length > ROPA_NOTE_MAX ? `Keep the note to ${ROPA_NOTE_MAX} characters.` : null;

/** An activity as the register's list route shows it (server/ws/ropa.ts activityView), as far as the export reads it. */
export interface RopaRowLike { id: string; status: string; ver: number; current: RopaFields | null; owner: string | null; approvedBy: string | null; approvedAt: number | null; reviewDue: string | null }
/** The rows the RoPA export takes in production (lib/exportDatasets.ts "ropa"): the versions in force, never a draft or a retired activity. */
export const ropaExportRows = (list: RopaRowLike[]) => list.filter((a) => a.status === "Approved" && a.current).map((a) => ({
  id: a.id, ...a.current!, owner: a.owner ?? "", version: `v${a.ver}`, approvedBy: a.approvedBy ?? "", approved: a.approvedAt ? new Date(a.approvedAt).toISOString().slice(0, 10) : "", reviewDue: a.reviewDue ?? "",
}));
