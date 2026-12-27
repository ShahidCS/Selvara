/* SSO phase S4: SCIM 2.0 Users (RFC 7643 and 7644; docs/architecture/SSO_SCIM_PLAN.md section 4.7). The protocol's shapes and the rules
   that need no database: the resource Selvara returns, the filters it understands, how a PATCH changes a user, and the token rules. Shared
   by the server (the control) and Team & Rules › Provisioning (which only shows them). Groups are phase S5. Draft for security review. */

import { cidrBlock, cidrCovers, type CidrBounds } from "./cidr";
import { DUTY_LABEL, dutyNeedsSecondAdmin, EXTRA_DUTIES, isDuty, presetDuties, toxicWith, type Duty } from "./duties";
import type { Tier } from "./governance";

export const SCIM_USER = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_LIST = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
export const SCIM_ERROR = "urn:ietf:params:scim:api:messages:2.0:Error";
export const SCIM_PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
export const SCIM_SPC = "urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig";
export const SCIM_RT = "urn:ietf:params:scim:schemas:core:2.0:ResourceType";
export const SCIM_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Schema";

/** Token lifetimes an admin may choose (days); at most two tokens are active, so one can replace the other without a gap. */
export const SCIM_TOKEN_DAYS = [90, 180, 365] as const;
export const SCIM_TOKENS_ACTIVE_MAX = 2;
/** An approved token is generated when its requester opens it, within this many minutes (as API keys). */
export const SCIM_REVEAL_MIN = 60;
/** Requests one token may make in an hour. */
export const SCIM_PER_HOUR = 2000;
/** The most users one list returns. */
export const SCIM_PAGE_MAX = 200;
/** The window `scim.bulkHold` counts deactivations and removals in. */
export const SCIM_WINDOW_MS = 10 * 60_000;
/** Source addresses one token may be limited to. */
export const SCIM_IPS_MAX = 10;
export const SCIM_LABEL_MAX = 80;

/** The link Selvara keeps between the identity provider's user and the person (workspace record `scim-user`, keyed by the person's id). */
export interface ScimUser {
  id: string; userName: string; externalId: string | null; givenName: string; familyName: string; displayName: string; active: boolean;
  createdAt: number; updatedAt: number; /** The token that created it. */ tokenId: string; /** Selvara created the identity for it (E-56). */ createdIdentity: boolean;
  /** Phase S5: a mapped group set this person's role (they are in at least one group mapped to Member, Risk Analyst or Process Owner). */ groupRole?: boolean;
  /** Duties a mapped group gave this person (only these are taken away when they leave the group; one an admin gave stays). */ groupDuties?: string[];
  /** The user was deleted: the link is over (server/scim.ts linkOf). Its record stays, without a name or an address, because the id of a removed
   *  record can never be used again and the identity provider may create the person again. */
  removedAt?: number;
}

export interface ScimError { schemas: string[]; status: string; scimType?: string; detail: string }
export const scimError = (status: number, detail: string, scimType?: string): ScimError => ({ schemas: [SCIM_ERROR], status: String(status), ...(scimType ? { scimType } : {}), detail });

const iso = (ms: number) => new Date(ms).toISOString();
/** The resource for a link, as SCIM clients expect it. */
export function userResource(u: ScimUser, base: string) {
  return {
    schemas: [SCIM_USER], id: u.id, ...(u.externalId ? { externalId: u.externalId } : {}), userName: u.userName,
    name: { givenName: u.givenName, familyName: u.familyName, formatted: [u.givenName, u.familyName].filter(Boolean).join(" ") },
    displayName: u.displayName, emails: [{ value: u.userName, type: "work", primary: true }], active: u.active,
    meta: { resourceType: "User", created: iso(u.createdAt), lastModified: iso(u.updatedAt), location: `${base}/Users/${u.id}` },
  };
}
export const listResponse = (resources: unknown[], total: number, startIndex: number) =>
  ({ schemas: [SCIM_LIST], totalResults: total, startIndex, itemsPerPage: resources.length, Resources: resources });

/** The filters Selvara answers: `userName eq "…"` and `externalId eq "…"` (what identity providers send to find a user before creating
 *  one). Anything else is an invalid filter (400), never an unfiltered list. */
export function parseFilter(f: string | undefined): { attr: "userName" | "externalId"; value: string } | null | "invalid" {
  if (f === undefined || f.trim() === "") return null;
  const m = /^\s*(userName|externalId|emails\.value|emails\[type eq "work"\]\.value)\s+eq\s+"((?:[^"\\]|\\.){1,320})"\s*$/i.exec(f);
  if (!m) return "invalid";
  const attr = /^externalId$/i.test(m[1]) ? "externalId" : "userName";
  return { attr, value: m[2].replace(/\\(.)/g, "$1") };
}

/** What a create or a replace asks for, checked. `userName` is the person's work email, lower case. */
export interface UserInput { userName: string; externalId: string | null; givenName: string; familyName: string; displayName: string; active: boolean }
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const EMAIL = /^[^\s@"<>]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,63}$/;
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : typeof v === "string" && /^(true|false)$/i.test(v) ? v.toLowerCase() === "true" : undefined);
export function userInput(b: Record<string, unknown>): UserInput | string {
  const userName = str(b.userName, 320).toLowerCase();
  if (!EMAIL.test(userName)) return "userName must be the person's work email address.";
  const name = (b.name && typeof b.name === "object" ? b.name : {}) as Record<string, unknown>;
  const givenName = str(name.givenName, 100); const familyName = str(name.familyName, 100);
  const displayName = str(b.displayName, 200) || [givenName, familyName].filter(Boolean).join(" ") || userName.split("@")[0];
  const active = b.active === undefined ? true : bool(b.active);
  if (active === undefined) return "active must be true or false.";
  const externalId = str(b.externalId, 200) || null;
  return { userName, externalId, givenName, familyName, displayName, active };
}

/** The address an email value carries: a string, or (Entra's `Add` on `emails`) a list or one entry, the primary or work entry first. */
function emailOf(v: unknown): string | null {
  if (typeof v === "string") return v.trim().toLowerCase();
  const list = (Array.isArray(v) ? v : v && typeof v === "object" ? [v] : []).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  const e = list.find((x) => x.primary === true || x.primary === "True" || x.primary === "true") ?? list.find((x) => String(x.type ?? "").toLowerCase() === "work") ?? list[0];
  return e && typeof e.value === "string" ? e.value.trim().toLowerCase() : null;
}
/** Applies a PatchOp to a user's fields (Okta sends `{ op: "replace", value: { active: false } }`, Microsoft Entra
 *  `{ op: "Replace", path: "active", value: "False" }`). Changing the userName (the person's email) is refused: an address change is
 *  for Selvara support, because the identity may belong to other companies too. */
export function applyPatch(cur: UserInput, body: Record<string, unknown>): UserInput | string {
  if (!Array.isArray(body.schemas) || !body.schemas.includes(SCIM_PATCH)) return "Send a PatchOp (urn:ietf:params:scim:api:messages:2.0:PatchOp).";
  const ops = Array.isArray(body.Operations) ? body.Operations : null;
  if (!ops || !ops.length || ops.length > 20) return "Operations must hold 1 to 20 operations.";
  const next: UserInput = { ...cur };
  const set = (path: string, v: unknown): string | null => {
    const p = path.toLowerCase();
    if (p === "active") { const b = bool(v); if (b === undefined) return "active must be true or false."; next.active = b; return null; }
    if (p === "name.givenname") { next.givenName = str(v, 100); return null; }
    if (p === "name.familyname") { next.familyName = str(v, 100); return null; }
    if (p === "name" && v && typeof v === "object") { const n = v as Record<string, unknown>; if ("givenName" in n) next.givenName = str(n.givenName, 100); if ("familyName" in n) next.familyName = str(n.familyName, 100); return null; }
    if (p === "displayname") { next.displayName = str(v, 200) || next.displayName; return null; }
    if (p === "externalid") { next.externalId = str(v, 200) || null; return null; }
    if (p === "username" || p.startsWith("emails")) return emailOf(v) === cur.userName ? null : "mutability";
    return null; // attributes Selvara does not keep (title, phone numbers, ...) are accepted and ignored
  };
  for (const raw of ops) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const op = String(o.op ?? "").toLowerCase();
    if (!["add", "replace", "remove"].includes(op)) return `Unsupported operation "${String(o.op ?? "").slice(0, 20)}".`;
    if (op === "remove") { if (String(o.path ?? "").toLowerCase() === "externalid") next.externalId = null; continue; }
    const why = typeof o.path === "string" && o.path ? set(o.path, o.value)
      : o.value && typeof o.value === "object" ? Object.entries(o.value as Record<string, unknown>).map(([k, v]) => set(k, v)).find((x) => x) ?? null
      : "An operation without a path needs an object value.";
    if (why) return why;
  }
  return next;
}

/** A token: "scim_<company code>_<token id>_<43 random characters>"; only an HMAC of it is stored. */
export const SCIM_TOKEN_RE = /^Bearer (scim_([a-z0-9-]{2,40})_([a-z0-9]{1,12})_[A-Za-z0-9_-]{43})$/;
/** Gap G3: a token's source list takes single addresses and networks, IPv4 up to /16 and IPv6 up to /32 (lib/cidr.ts). */
export const SCIM_IP_BOUNDS: CidrBounds = { minV4: 16, minV6: 32 };
/** The admin's request for a token, checked: a label, a lifetime and optional source addresses (IPv4 or IPv6 addresses or networks). */
export function tokenRequestBlock(label: string, days: number, ips: readonly string[]): string | null {
  if (!label.trim()) return "Give the token a label, for example the identity provider's name.";
  if (label.length > SCIM_LABEL_MAX) return `A label has at most ${SCIM_LABEL_MAX} characters.`;
  if (!(SCIM_TOKEN_DAYS as readonly number[]).includes(days)) return `Choose ${SCIM_TOKEN_DAYS.join(", ")} days.`;
  if (ips.length > SCIM_IPS_MAX) return `List at most ${SCIM_IPS_MAX} addresses.`;
  for (const x of ips) { const why = cidrBlock(x, SCIM_IP_BOUNDS); if (why) return why; }
  return null;
}
/** Whether a source address is allowed by the token's list (an empty list allows any). Entries stored before G3 (an IPv4 address or a /24)
 *  are read the same way. */
export function ipAllowed(ips: readonly string[], ip: string): boolean {
  if (!ips.length) return true;
  return ips.some((n) => cidrCovers(n, ip));
}

/* ---------------- SSO phase S5: Groups and role mapping (plan section 4.7, decision D3) ---------------- */
export const SCIM_GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";
/** Groups a company may push, and members one group holds. */
export const SCIM_GROUPS_MAX = 500; export const SCIM_GROUP_MEMBERS_MAX = 5000;
/** Roles a group maps to directly (a person gets the highest); the most a mapping may give without a person deciding. */
export const SCIM_MAP_DIRECT = ["employee", "analyst", "owner"] as const;
/** Roles a group may name, each given only through a team request a company admin files and a second admin approves. */
export const SCIM_MAP_REVIEWED = ["admin", "billing"] as const;
export const SCIM_ROLE_RANK: Readonly<Record<string, number>> = { employee: 0, analyst: 1, owner: 2 };
export const isMappableRole = (r: string) => (SCIM_MAP_DIRECT as readonly string[]).includes(r) || (SCIM_MAP_REVIEWED as readonly string[]).includes(r);
/** Why a group may not map to this role (null: it may). External Auditor, Vendor Contact and Trust Center Visitor are never mapped. */
export const mappingBlock = (role: string): string | null => (role === "" || isMappableRole(role) ? null : "A group maps to Member, Risk Analyst, Process Owner, Company Admin or Billing admin only.");

/** The role groups give a person whose role SCIM manages: the highest direct role of their mapped groups, else Member; and the reviewed role
 *  (Company Admin before Billing admin) one of their groups asks for, if any. */
export function rolesFromGroups(mapped: readonly string[]): { direct: string; reviewed: string | null } {
  let direct = "employee";
  for (const r of mapped) if ((SCIM_ROLE_RANK[r] ?? -1) > SCIM_ROLE_RANK[direct]) direct = r;
  return { direct, reviewed: mapped.includes("admin") ? "admin" : mapped.includes("billing") ? "billing" : null };
}

export interface GroupInput { displayName: string; externalId: string | null; members: string[] }
const memberIds = (v: unknown): string[] | string => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return "members must be a list of { value: <user id> }.";
  const out = v.map((m) => (m && typeof m === "object" ? str((m as Record<string, unknown>).value, 60) : "")).filter(Boolean);
  return out.length > SCIM_GROUP_MEMBERS_MAX ? `A group holds at most ${SCIM_GROUP_MEMBERS_MAX} members.` : [...new Set(out)];
};
/** A group to create or replace, checked. */
export function groupInput(b: Record<string, unknown>): GroupInput | string {
  const displayName = str(b.displayName, 200); if (!displayName) return "displayName is required.";
  const members = memberIds(b.members); if (typeof members === "string") return members;
  return { displayName, externalId: str(b.externalId, 200) || null, members };
}
/** Applies a PatchOp to a group: Okta (`replace` with a value object, `add`/`remove` on `members`, `members[value eq "id"]`) and Microsoft
 *  Entra (`Add`/`Remove` with path `members` and a value list, `Replace` of `displayName`). */
export function applyGroupPatch(cur: GroupInput, body: Record<string, unknown>): GroupInput | string {
  if (!Array.isArray(body.schemas) || !body.schemas.includes(SCIM_PATCH)) return "Send a PatchOp (urn:ietf:params:scim:api:messages:2.0:PatchOp).";
  const ops = Array.isArray(body.Operations) ? body.Operations : null;
  if (!ops || !ops.length || ops.length > 50) return "Operations must hold 1 to 50 operations.";
  const next: GroupInput = { ...cur, members: [...cur.members] };
  for (const raw of ops) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const op = String(o.op ?? "").toLowerCase(); const path = typeof o.path === "string" ? o.path.trim() : "";
    if (!["add", "replace", "remove"].includes(op)) return `Unsupported operation "${String(o.op ?? "").slice(0, 20)}".`;
    const one = /^members\[value eq "([^"]{1,60})"\]$/i.exec(path);
    if (one) { if (op === "remove") next.members = next.members.filter((x) => x !== one[1]); else if (!next.members.includes(one[1])) next.members.push(one[1]); continue; }
    if (path.toLowerCase() === "members") {
      const ids = memberIds(o.value === undefined ? [] : Array.isArray(o.value) ? o.value : [o.value]); if (typeof ids === "string") return ids;
      if (op === "remove") next.members = ids.length ? next.members.filter((x) => !ids.includes(x)) : [];
      else if (op === "replace") next.members = ids;
      else for (const id of ids) if (!next.members.includes(id)) next.members.push(id);
      continue;
    }
    if (path.toLowerCase() === "displayname") { const v = str(o.value, 200); if (!v) return "displayName cannot be empty."; next.displayName = v; continue; }
    if (path.toLowerCase() === "externalid") { next.externalId = op === "remove" ? null : str(o.value, 200) || null; continue; }
    if (!path && o.value && typeof o.value === "object" && !Array.isArray(o.value)) {
      const v = o.value as Record<string, unknown>;
      if ("displayName" in v) { const n = str(v.displayName, 200); if (!n) return "displayName cannot be empty."; next.displayName = n; }
      if ("externalId" in v) next.externalId = str(v.externalId, 200) || null;
      if ("members" in v) { const ids = memberIds(v.members); if (typeof ids === "string") return ids; next.members = op === "add" ? [...new Set([...next.members, ...ids])] : ids; }
      continue;
    }
    if (path === "id") continue; // Okta sends the group's own id back; it never changes
    return `Unsupported path "${path.slice(0, 40)}".`;
  }
  if (next.members.length > SCIM_GROUP_MEMBERS_MAX) return `A group holds at most ${SCIM_GROUP_MEMBERS_MAX} members.`;
  return next;
}
/** The display filter for groups: `displayName eq "…"` or `externalId eq "…"`. */
export function parseGroupFilter(f: string | undefined): { attr: "displayName" | "externalId"; value: string } | null | "invalid" {
  if (f === undefined || f.trim() === "") return null;
  const m = /^\s*(displayName|externalId)\s+eq\s+"((?:[^"\\]|\\.){1,200})"\s*$/i.exec(f);
  return m ? { attr: /^externalId$/i.test(m[1]) ? "externalId" : "displayName", value: m[2].replace(/\\(.)/g, "$1") } : "invalid";
}

/* ---------------- Duties in a mapping (owner decision, 2026-12-19; SOD_MATRIX section 37) ---------------- */
/** Extra duties one mapping may give. */
export const SCIM_MAP_DUTIES_MAX = 5;
/** Why a mapping may not give these duties beside this role on this plan tier (null: it may). Workspace Admin is never an extra; on the
 *  Regulated tier the mapping itself may not hold a toxic combination (one with another group is checked per person, when it applies). */
export function mappingDutiesBlock(role: string, duties: readonly unknown[], tier: Tier): string | null {
  if (duties.length > SCIM_MAP_DUTIES_MAX) return `A mapping gives at most ${SCIM_MAP_DUTIES_MAX} duties.`;
  const held: Duty[] = (SCIM_MAP_DIRECT as readonly string[]).includes(role) ? presetDuties(role, tier) : [];
  for (const x of duties) {
    if (!isDuty(x) || !EXTRA_DUTIES.includes(x)) return "Choose duties from the list. Workspace Admin comes with the Company Admin role only.";
    if (duties.indexOf(x) !== duties.lastIndexOf(x)) return `${DUTY_LABEL[x]} is listed twice.`;
    const toxic = tier === "regulated" ? toxicWith(held, x) : null; if (toxic) return toxic;
    held.push(x);
  }
  return null;
}
/** What groups do to one person's extra duties. `want`: the duties of their mapped groups; `stored`: their extra duties now; `managed`: the
 *  ones groups gave before. A duty that decides nothing is added at once; Compliance Lead, Risk Committee member and Internal Auditor are held
 *  for a company admin (`ask`); a duty groups gave and no group gives now is removed. A duty an admin gave is never removed by groups. */
export function dutyPlan(want: readonly string[], stored: readonly string[], managed: readonly string[]): { add: Duty[]; ask: Duty[]; remove: Duty[] } {
  const w = [...new Set(want)].filter((x): x is Duty => isDuty(x) && EXTRA_DUTIES.includes(x));
  const add = w.filter((x) => !stored.includes(x) && !dutyNeedsSecondAdmin(x));
  const ask = w.filter((x) => !stored.includes(x) && dutyNeedsSecondAdmin(x));
  const remove = managed.filter((x): x is Duty => isDuty(x) && stored.includes(x) && !w.includes(x));
  return { add, ask, remove };
}
