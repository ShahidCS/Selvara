/* A company's Record of Processing Activities (GDPR Article 30), kept in the app (GAP-072, owner decision 13; CONTROLS GOV-08; SOD_MATRIX
   section 21). The rules the server (server/ws/ropa.ts) and the screen share. Pure: no storage, no browser.
   - Company admins keep the register. An activity starts as a draft (blank, or copied from the reference template below); a draft becomes the
     version in force only when a different company admin approves it (four-eyes `ropa.version`): never a person who edited that draft.
     Retiring an activity in force is approved the same way (`ropa.retire`). Every approved version is kept.
   - The reference template is the product's own list of what the app processes (src/data/platform.json ROPA), without the platform's own
     activities. It is a starting point to adapt, never the company's register: the DPO owns that.
   This is draft compliance content for qualified review (organisation rule: compliance outputs are drafts). */
import plat from "@/data/platform.json";

/** The Article 30(1) fields of an activity, in the order the screen and the export show them (a controller's; a processor's: fieldsFor). */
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
/* BP-021: what the company is for this activity. A processor's record (Article 30(2)) names the controllers it works for and the categories of
   processing, and is never asked for a lawful basis or data subjects: those are the controllers' to state. Required for a new activity and for
   the next version of one approved before roles were kept, which reads "Role not set" until then. */
export type RopaRole = "controller" | "joint" | "processor";
export const ROPA_ROLES: readonly { key: RopaRole; label: string; help: string }[] = [
  { key: "controller", label: "Controller", help: "Your company decides why and how the personal data is processed." },
  { key: "joint", label: "Joint controller", help: "Your company decides it together with another organisation." },
  { key: "processor", label: "Processor", help: "Your company processes the data for others, on their instructions. The record names them instead of a lawful basis (Article 30(2))." },
];
export const ROPA_ROLE_NOT_SET = "Role not set";
export const ROPA_ROLE_NEEDED = "Role: choose controller, joint controller or processor.";
export const ropaRoleLabel = (f: { role?: RopaRole } | null | undefined): string => ROPA_ROLES.find((r) => r.key === f?.role)?.label ?? ROPA_ROLE_NOT_SET;
/** The two fields a processor's record has where a controller's has the lawful basis and the data subjects. */
export const ROPA_PROCESSOR_FIELDS = [
  { key: "controllers", label: "Controllers served", max: 600, min: 3 },
  { key: "processing", label: "Categories of processing", max: 600, min: 3 },
] as const;
export type RopaProcessorKey = (typeof ROPA_PROCESSOR_FIELDS)[number]["key"];
export type RopaFields = Record<RopaKey, string> & Partial<Record<RopaProcessorKey, string>> & { role?: RopaRole };
export type RopaFieldDef = (typeof ROPA_FIELDS)[number] | (typeof ROPA_PROCESSOR_FIELDS)[number];
const NOT_FOR_PROCESSOR: readonly string[] = ["basis", "subjects"];
/** The fields a record with this role has, in order. */
export const ropaFieldsFor = (role: RopaRole | undefined): readonly RopaFieldDef[] =>
  (role === "processor" ? ROPA_FIELDS.flatMap((d): RopaFieldDef[] => (d.key === "basis" ? [...ROPA_PROCESSOR_FIELDS] : d.key === "subjects" ? [] : [d])) : ROPA_FIELDS);
/** Every field of either kind of record, in order (comparisons and the export). */
const ALL_FIELDS: readonly RopaFieldDef[] = ROPA_FIELDS.flatMap((d): RopaFieldDef[] => (d.key === "basis" ? [...ROPA_PROCESSOR_FIELDS, d] : [d]));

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
  const cut = (f: RopaFieldDef) => String(o[f.key] ?? "").trim().slice(0, f.max + 1);
  const role = ROPA_ROLES.find((r) => r.key === o.role)?.key; const processor = role === "processor";
  return { ...(Object.fromEntries(ROPA_FIELDS.map((f) => [f.key, processor && NOT_FOR_PROCESSOR.includes(f.key) ? "" : cut(f)])) as Record<RopaKey, string>), ...(role ? { role } : {}),
    ...(processor ? Object.fromEntries(ROPA_PROCESSOR_FIELDS.map((f) => [f.key, cut(f)])) : {}) };
}
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Why these fields can't be saved (null: they can). Line breaks are allowed in the longer fields, never in the activity's name. */
export function ropaFieldsBlock(f: RopaFields): string | null {
  if (!f.role) return ROPA_ROLE_NEEDED;
  for (const d of ropaFieldsFor(f.role)) {
    const v = f[d.key] ?? "";
    if (v.length < d.min) return d.min === 1 ? `${d.label}: write "None" if there are none.` : `${d.label}: at least ${d.min} characters.`;
    if (v.length > d.max) return `${d.label}: at most ${d.max} characters.`;
    if (CONTROL.test(v) || (d.key === "name" && /[\r\n]/.test(v))) return `${d.label} can't contain control characters${d.key === "name" ? " or line breaks" : ""}.`;
  }
  return null;
}
/** The labels of the fields that differ ("Role" first, and "Owner" when the owner changes). */
export function ropaChanges(from: RopaFields | null, to: RopaFields, ownerFrom?: string | null, ownerTo?: string | null): string[] {
  const out: string[] = [...(from?.role !== to.role ? ["Role"] : []), ...ALL_FIELDS.filter((d) => (from?.[d.key] ?? "") !== (to[d.key] ?? "")).map((d) => d.label)];
  if ((ownerFrom ?? null) !== (ownerTo ?? null)) out.push("Owner");
  return out;
}
export const sameRopaFields = (a: RopaFields, b: RopaFields) => a.role === b.role && ALL_FIELDS.every((d) => (a[d.key] ?? "") === (b[d.key] ?? ""));
/** A version's fields for reading, the role first; against `prev`, what each was, and the fields the new role does not have. */
export function ropaRows(f: RopaFields, prev?: RopaFields | null): { label: string; value: string; was?: string }[] {
  const own = ropaFieldsFor(f.role); const row = (label: string, value: string, was: string | undefined) => ({ label, value, ...(prev && was !== value ? { was: was || "Not filled in" } : {}) });
  return [row("Role", ropaRoleLabel(f), prev ? ropaRoleLabel(prev) : undefined),
    ...ALL_FIELDS.filter((d) => own.includes(d) || !!prev?.[d.key]).map((d) => row(d.label, own.includes(d) ? f[d.key] ?? "" : "Removed: not part of this role's record", prev?.[d.key] ?? ""))];
}
/** The change note a request needs. */
export const ropaNoteBlock = (note: string): string | null =>
  note.trim().length < ROPA_NOTE_MIN ? `Say what changed and why, in at least ${ROPA_NOTE_MIN} characters (for a review with no change, say so).`
    : note.trim().length > ROPA_NOTE_MAX ? `Keep the note to ${ROPA_NOTE_MAX} characters.` : null;

/** An activity as the register's list route shows it (server/ws/ropa.ts activityView), as far as the export reads it. */
export interface RopaRowLike { id: string; status: string; ver: number; current: RopaFields | null; owner: string | null; approvedBy: string | null; approvedAt: number | null; reviewDue: string | null }
/** The rows the RoPA export takes in production (lib/exportDatasets.ts "ropa"): the versions in force, never a draft or a retired activity. */
export const ropaExportRows = (list: RopaRowLike[]) => list.filter((a) => a.status === "Approved" && a.current).map((a) => ({
  id: a.id, ...a.current!, role: ropaRoleLabel(a.current), owner: a.owner ?? "", version: `v${a.ver}`, approvedBy: a.approvedBy ?? "", approved: a.approvedAt ? new Date(a.approvedAt).toISOString().slice(0, 10) : "", reviewDue: a.reviewDue ?? "",
}));
