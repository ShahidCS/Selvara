/* Platform-admin Customers & Usage stubs (plan/seat changes, module entitlements, onboarding, tenant users). Mock mode mutates the in-memory
 * CUSTOMERS / USERS / TENANT_ADMINS; the caller does adminLog / toast.
 * The real API MUST: authorize every call as a platform admin (support or super) server-side, scope every user operation to the customer (tenant)
 * in the URL and reject a user id that belongs to another tenant, validate enums/emails/lengths again, make onboarding idempotent (client request id),
 * send invitations itself with single-use expiring tokens, and write the audit entry in the same transaction as the change. */
import plans from "@/data/plans.json";
import { CUSTOMERS, REGION_TREE, TENANT_ADMINS, custList } from "@/lib/platform";
import { adminLog } from "@/lib/adminAudit";
import { ELEV_REASON_MIN, assertElevated, ticketNote, validTicket } from "@/lib/elevation";
import { createAdminApproval, decideAdminApproval, withdrawAdminApproval } from "@/lib/adminApprovals";
import { getApproval, sweepExpired, type Approval } from "@/lib/approvals";
import { legalHoldOn } from "@/lib/legalHold";
import { modAllowed, ROLES } from "@/lib/rbac";
import { closeHoldBlock, RETENTION_DEFS } from "@/lib/retention";
import { reasonBlock } from "@/lib/rules";
import { billingContactLeftEntry, sameMailbox } from "@/lib/billingContact";
import { SodError, assertRole, getActor, isSamePerson } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { USERS, nextUserId, usersFor, type TenantUser } from "@/lib/tenantUsers";
import { clampText, isEmail } from "@/lib/security";
import { ApiError, apiFetch, viaApi } from "./http";
import { PLANS } from "./billing";

/* eslint-disable @typescript-eslint/no-explicit-any */
export { USERS, usersFor };
export type { TenantUser };
export const PLAN_MODULES: string[] = plans.PLAN_MODULES;
import { USER_ROLES } from "./team";
export { USER_ROLES };
export const ONBOARD_REGIONS = ["UAE", "Saudi Arabia", "Pakistan", "UK", "Ireland", "Singapore", "US"];
export const ONBOARD_CURRENCIES = ["AED", "SAR", "PKR", "USD", "GBP", "EUR", "SGD"];
export const ONBOARD_BILLING_METHODS = ["Card or bank debit (Stripe)", "Invoice and bank transfer"];
export const ONBOARD_CYCLES = ["Monthly", "Annual", "Quarterly"];
export const ONBOARD_PLANS = ["Starter", "Professional", "Enterprise"];
const post = <T,>(path: string, body: unknown) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });
const del = <T,>(path: string) => apiFetch<T>(path, { method: "DELETE" });

/** Module access (support and super both have it): browsing only. Every MUTATION additionally needs an active elevated session (docs/security/SOD_MATRIX.md section 2). */
export const customersCanManage = (roleId: string) => modAllowed(roleId, "admin", "customers");
/** Deny by default for every mutation: role (super / super2 / support as the source allowed), module access, then an active elevation.
 *  Support passes the role check but can never elevate, so it can browse but not change. */
function guard(what = "customer changes") {
  if (!customersCanManage(appStore.get().role)) throw new ApiError(403, "Not authorized");
  assertRole(what, "super", "support"); assertElevated();
}
const audit = (action: string, object: string, o: { tenant?: string; before?: string; after?: string; categories?: string[]; basis?: string } = {}) =>
  adminLog(action, object, { ...o, after: (o.after || "") + ticketNote(), categories: o.categories || ["Account"] });
const reasonOf = (r: unknown) => {
  const t = clampText(r, 300);
  if (t.length < ELEV_REASON_MIN) throw new SodError(`Enter a reason of at least ${ELEV_REASON_MIN} characters.`);
  return t;
};
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
/** Customer ids come from the URL / UI: always looked up as an own property of CUSTOMERS. */
export const findCustomer = (id: unknown): any | null => (typeof id === "string" && own(CUSTOMERS, id) ? CUSTOMERS[id] : null);
const must = (id: string) => { const c = findCustomer(id); if (!c) throw new ApiError(404, "Unknown customer"); return c; };

/** Prototype: custInit (lazy defaults for modules, limits, seatLimit; sets _pinit). */
export function custInit(c: any) {
  if (c._pinit) return c; c._pinit = true;
  const p = PLANS[c.plan] || PLANS.Professional;
  if (!c.modules) c.modules = p.modules.slice();
  if (!c.limits) c.limits = Object.assign({}, p.limits);
  if (!c.seatLimit) c.seatLimit = parseInt(String(c.seats).split("/")[1] || String(p.seats), 10) || p.seats;
  return c;
}
export const planOf = (c: any) => PLANS[c.plan] || PLANS.Professional;

/** Prototype: custDoChangePlan. Owner decision: downgrading below seats in use is BLOCKED (the prototype allowed it); a reason is required; elevation + audit.
 *  `mrr` is set to the USD list price even for non-USD customers (source). */
export function changePlan(id: string, pn: string, reason: string) {
  return viaApi<any>(() => {
    guard("plan changes"); const c = must(id); if (!own(PLANS, pn)) throw new ApiError(400, "Unknown plan");
    const why = reasonOf(reason);
    custInit(c); const p = PLANS[pn]; const used = Number(c.usage?.seatsUsed) || 0;
    if (p.seats < used) throw new SodError(`Cannot move to ${pn}: ${used} seats are in use and ${pn} includes ${p.seats}. Remove users first.`);
    const before = c.plan + ", " + c.seatLimit + " seats";
    c.plan = pn; c.seatLimit = p.seats; c.limits = Object.assign({}, p.limits);
    c.modules = Array.from(new Set(p.modules.concat(c.modules || []))); c.seats = c.usage.seatsUsed + " / " + p.seats; if (c.status !== "Trial") c.mrr = p.price;
    audit("customer.plan.changed", c.name + " → " + pn, { tenant: id, before, after: pn + ", " + p.seats + " seats; reason: " + why, categories: ["Billing"] });
    return c;
  }, () => post<any>(`/customers/${encodeURIComponent(id)}/plan`, { plan: pn, reason }));
}
/** Prototype: custToggleModule. Returns whether the module was enabled before (so the caller logs enabled/disabled). Turning on a module outside
 *  the customer's plan is a chargeable add-on, so it needs a reason, recorded with the change. */
export function toggleModule(id: string, mod: string, reason = "") {
  return viaApi<{ had: boolean }>(() => {
    guard("module changes"); const c = must(id); if (!PLAN_MODULES.includes(mod)) throw new ApiError(400, "Unknown module");
    custInit(c); const had = c.modules.includes(mod); const addOn = !had && !planOf(c).modules.includes(mod);
    const why = addOn ? reasonOf(reason) : "";
    c.modules = had ? c.modules.filter((x: string) => x !== mod) : c.modules.concat([mod]);
    audit("customer.module." + (had ? "disabled" : "enabled"), c.name + ": " + mod, { tenant: id, categories: ["Billing"], ...(addOn ? { after: "Chargeable add-on; reason: " + why } : {}) });
    return { had };
  }, () => post<{ had: boolean }>(`/customers/${encodeURIComponent(id)}/modules`, { module: mod, reason }));
}

export interface OnboardInput { name: string; adminName: string; adminEmail: string; region: string; plan: string; currency: string; cycle: string; billingMethod: string; modules: string[]; reason: string }
/** Prototype: onboardSubmit (after validation). Creates a Trial tenant plus its Company Admin entry. Returns the new customer. */
export function onboard(input: OnboardInput) {
  return viaApi<any>(() => {
    guard("customer onboarding"); const why = reasonOf(input.reason);
    const name = clampText(input.name, 100), an = clampText(input.adminName, 100), ae = clampText(input.adminEmail, 254);
    if (!name || !an || !isEmail(ae)) throw new ApiError(400, "Invalid input");
    if (!ONBOARD_REGIONS.includes(input.region) || !ONBOARD_PLANS.includes(input.plan) || !ONBOARD_CURRENCIES.includes(input.currency) || !ONBOARD_CYCLES.includes(input.cycle) || !ONBOARD_BILLING_METHODS.includes(input.billingMethod)) throw new ApiError(400, "Invalid input");
    let n = custList().length + 101; while (own(CUSTOMERS, "cust-" + n)) n++; const id = "cust-" + n;
    const p = PLANS[input.plan] || PLANS.Professional;
    const mods = PLAN_MODULES.filter((m) => input.modules.includes(m));
    CUSTOMERS[id] = {
      id, name, plan: input.plan, cycle: input.cycle, billingMethod: input.billingMethod, region: input.region, currency: input.currency, contact: { name: an, email: ae }, address: input.region,
      seats: "0 / " + p.seats, seatLimit: p.seats, modules: mods.length ? mods : p.modules.slice(), limits: Object.assign({}, p.limits), status: "Trial", balance: 0, next: "Trial ends in 30 days", mrr: 0,
      usage: { apiCalls: [2, 3, 4, 5, 6, 7, 8], screenings: 0, idv: 0, storageGB: 2, seatsUsed: 0 }, invoices: [], _pinit: true,
    };
    TENANT_ADMINS.push({ id: "TA-" + (TENANT_ADMINS.length + 1), name: an, email: ae, custId: id, role: "Company Admin", mfa: "Not enrolled", last: "-" });
    audit("customer.onboarded", name + ", " + input.region, { tenant: id, after: "Plan " + input.plan + "; reason: " + why, basis: "Contract", categories: ["Account", "Billing"] });
    return CUSTOMERS[id];
  }, () => post<any>("/customers", input));
}

/* ---- tenant users (isolation by custId) ---- */
const userOf = (cid: string, uid: string) => { must(cid); const u = USERS.find((x) => x.id === uid); if (!u || u.custId !== cid) throw new ApiError(404, "Unknown user"); return u; };
export const findUser = (uid: string) => USERS.find((u) => u.id === uid);
export type UserAction = "resetmfa" | "resetpw" | "resend" | "verify" | "logout" | "suspend" | "activate";
/** Prototype: uAct state changes (resetmfa -> "Reset pending", suspend/activate). Others only log + toast in the caller. */
const USER_AUDIT: Record<UserAction, [string, string]> = {
  resetmfa: ["user.mfa.reset", ""], resetpw: ["user.password.reset", "Password reset email sent"], resend: ["user.invite.resent", ""], verify: ["user.verification.resent", ""],
  logout: ["user.session.revoked", "All sessions revoked"], suspend: ["user.suspended", "Suspended"], activate: ["user.reactivated", "Active"],
};
/** MFA resets are NOT done here any more: they need identity checks, a ticket and a second approver (docs/security/SOD_MATRIX.md section 4), i.e. the MFA Resets module. */
export const MFA_RESET_VIA_MODULE = "MFA resets need a request and a second approver. Use MFA Resets.";
export function userAction(cid: string, uid: string, kind: UserAction) {
  return viaApi<TenantUser>(() => {
    guard("tenant user changes"); if (kind === "resetmfa") throw new SodError(MFA_RESET_VIA_MODULE);
    const u = userOf(cid, uid); if (!own(USER_AUDIT, kind)) throw new ApiError(400, "Unknown action");
    if (kind === "suspend") u.status = "Suspended"; else if (kind === "activate") u.status = "Active";
    audit(USER_AUDIT[kind][0], u.name + ", " + must(cid).name, { tenant: cid, after: USER_AUDIT[kind][1] });
    return u;
  }, () => post<TenantUser>(`/customers/${encodeURIComponent(cid)}/users/${encodeURIComponent(uid)}/actions`, { kind }));
}
export function removeUser(cid: string, uid: string) {
  return viaApi<TenantUser>(() => {
    guard("tenant user removal"); const u = userOf(cid, uid); USERS.splice(USERS.indexOf(u), 1);
    const c = must(cid); audit("user.removed", u.name + ", " + c.name, { tenant: cid });
    if (sameMailbox(c.contact.email, u.email)) { c.contact.left = true; audit("billing.contact.left", billingContactLeftEntry(c.contact.name), { tenant: cid }); } // still the named contact, with a warning
    return u;
  }, () => del<TenantUser>(`/customers/${encodeURIComponent(cid)}/users/${encodeURIComponent(uid)}`));
}
export interface UserInput { name: string; email: string; role: string; country: string }
function checkUser(v: UserInput): UserInput {
  const name = clampText(v.name, 100), email = clampText(v.email, 254);
  if (!name || !isEmail(email) || !(USER_ROLES as string[]).includes(v.role) || !own(REGION_TREE, v.country)) throw new ApiError(400, "Invalid input");
  return { name, email, role: v.role, country: v.country };
}
/** Prototype: uCreate (status Invited, MFA Not enrolled, no city, last "-"). */
export function createUser(cid: string, v: UserInput) {
  return viaApi<TenantUser>(() => {
    guard("tenant user changes"); const cu = must(cid); const c = checkUser(v);
    const u: TenantUser = { id: nextUserId(), name: c.name, email: c.email, custId: cid, role: c.role, status: "Invited", mfa: "Not enrolled", country: c.country, last: "-" };
    if (sameMailbox(cu.contact.email, u.email)) delete cu.contact.left; // the billing contact is a member again
    USERS.push(u); audit("user.created", u.name + " (" + u.role + "), " + cu.name, { tenant: cid }); return u;
  }, () => post<TenantUser>(`/customers/${encodeURIComponent(cid)}/users`, v));
}
/** Prototype: uSave (Object.assign of name/email/country). The role is never changed here: a role change is a request (requestUserRole). */
export function saveUser(cid: string, uid: string, v: UserInput) {
  return viaApi<TenantUser>(() => {
    guard("tenant user changes"); const u = userOf(cid, uid); const c = checkUser(v);
    if (c.role !== u.role) throw new SodError(ROLE_VIA_REQUEST);
    Object.assign(u, c);
    audit("user.updated", u.name + ", " + must(cid).name, { tenant: cid }); return u;
  }, () => post<TenantUser>(`/customers/${encodeURIComponent(cid)}/users/${encodeURIComponent(uid)}`, v));
}

/* ---- Owner decision 2026-12-06: a tenant user's role change by platform staff needs a second elevated super admin ----
 * An elevated super admin asks with a reason (10+ characters); a DIFFERENT elevated super admin approves within 24 hours (the shared admin
 * approvals: never the requester). The user's customer and current role are checked again when it is approved. The request, the decision,
 * an expiry and the change are written to the admin log. The server has no such action: platform staff never change a company's roles
 * there (its admins do, with their own four eyes, in Team & Rules). */
export const USER_ROLE_KIND = "customer.user-role";
export const ROLE_VIA_REQUEST = "A role change needs a second elevated super admin. Use Change role.";
interface RolePayload { cid: string; uid: string; name: string; from: string; to: string; reason: string }
/** Asks to change a tenant user's role. Nothing changes until another elevated super admin approves. */
export function requestUserRole(cid: string, uid: string, role: string, reasonRaw: string) {
  return viaApi<Approval>(() => {
    guard("tenant user role changes"); const u = userOf(cid, uid); const c = must(cid);
    if (!(USER_ROLES as string[]).includes(role)) throw new ApiError(400, "Unknown role");
    if (role === u.role) throw new SodError(`${u.name} already has the ${role} role.`);
    const reason = clampText(reasonRaw, 300); const short = reasonBlock(reason); if (short) throw new SodError(short);
    const p: RolePayload = { cid, uid, name: u.name, from: u.role, to: role, reason };
    return createAdminApproval({ kind: USER_ROLE_KIND, title: `Change ${u.name}'s role at ${c.name}: ${u.role} → ${role}`, subject: cid + "/" + uid, payload: { ...p }, ticket: "" });
  }, () => post<Approval>(`/customers/${encodeURIComponent(cid)}/users/${encodeURIComponent(uid)}/role`, { role, reason: reasonRaw }));
}
/** Approve or reject (a different elevated super admin, reason 10+ characters). Approval checks the user is still in that customer with the
 *  role the request started from, then changes it and records user.role.changed with both names. */
export function decideUserRole(approvalId: string, approveIt: boolean, reason: string) {
  sweepExpired(); // a request that ran out is recorded as expired first (as the server does)
  return decideAdminApproval(USER_ROLE_KIND, approvalId, approveIt, reason, (a) => {
    const p = a.payload as unknown as RolePayload; const u = findUser(p.uid);
    if (!u || u.custId !== p.cid) throw new SodError(`${p.name} is no longer a user of this customer. Reject this request.`);
    if (u.role !== p.from) throw new SodError(`${p.name}'s role changed since the request (now ${u.role}). Reject this request.`);
  }, (a) => {
    const p = a.payload as unknown as RolePayload; const u = userOf(p.cid, p.uid); u.role = p.to;
    audit("user.role.changed", u.name + ": " + p.from + " → " + p.to + ", " + must(p.cid).name, { tenant: p.cid, before: p.from, after: `${p.to}; reason: ${p.reason}; requested by ${a.requestedBy}; approved by ${getActor().name} (${a.id})` });
  });
}
export const withdrawUserRole = (approvalId: string) => withdrawAdminApproval(USER_ROLE_KIND, approvalId);

/* ---- GAP-077: closing a company (demonstration build; the server does this with migration 0022, src/server/closure.ts) ----
 * An elevated super admin asks with a reason and a ticket; a different elevated super admin approves (four eyes, the shared admin
 * approvals). The company is then suspended, its admins may export for 30 days, and a cancellation in that time (four eyes too) restores it.
 * After the 30 days the daily job deletes the company's users and workspace; its invoices are kept. Deny by default throughout. */
export const CLOSE_KIND = "company.close";
export const CANCEL_CLOSE_KIND = "company.close.cancel";
export const CLOSE_WINDOW_MS = 30 * 86_400_000;
export interface DemoClosure { status: "Window" | "Cancelled" | "Deleted"; approvalId: string; approvedAt: number; exportUntil: number; previousStatus: string; reason: string; ticket: string; requestedBy: string; approvedBy: string; deletedAt?: number }
/** BP-010: the kinds of this customer's records under a legal hold. The demonstration has one workspace, that of the company roles. */
const WORKSPACE = ROLES.find((r) => r.tenant)?.tenant;
export const customerHolds = (id: string): string[] => (id === WORKSPACE ? RETENTION_DEFS.filter((d) => legalHoldOn(d.id)).map((d) => d.id) : []);
const closureOf = (c: any): DemoClosure | null => c.closure ?? null;
export function requestCloseCompany(id: string, reason: string, ticket: string) {
  return viaApi(() => {
    guard("closing a company"); const c = must(id); const why = reasonOf(reason);
    if (!validTicket(ticket)) throw new SodError("Enter a ticket reference such as OPS-1234.");
    if (c.status === "Closed") throw new SodError("This company is already closed.");
    if (closureOf(c)?.status === "Window") throw new SodError("A closure is already open for this company.");
    const held = closeHoldBlock(c.name, customerHolds(id), c.status === "Suspended"); if (held) throw new SodError(held);
    return createAdminApproval({ kind: CLOSE_KIND, title: `Close company ${c.name}: suspend now, delete after a 30-day export window`, subject: id, payload: { id, reason: why }, ticket: ticket.trim() });
  }, () => post<any>("/admin/closures", { ref: id, reason, ticket }));
}
export function requestCancelClose(id: string, reason: string, ticket: string) {
  return viaApi(() => {
    guard("cancelling a closure"); const c = must(id); const why = reasonOf(reason); const cl = closureOf(c);
    if (!validTicket(ticket)) throw new SodError("Enter a ticket reference such as OPS-1234.");
    if (!cl || cl.status !== "Window") throw new SodError("No closure is open for this company.");
    if (Date.now() >= cl.exportUntil && !customerHolds(id).length) throw new SodError("The export window has ended; the company is being deleted.");
    return createAdminApproval({ kind: CANCEL_CLOSE_KIND, title: `Cancel the closure of ${c.name}: give access back`, subject: id, payload: { id, reason: why }, ticket: ticket.trim() });
  }, () => post<any>(`/admin/closures/${encodeURIComponent(id)}/cancel`, { reason, ticket }));
}
/** Approves or rejects a closure or its cancellation: a different elevated super admin (the shared engine refuses the requester). */
export function decideClosure(approvalId: string, approveIt: boolean, reason: string) {
  return decideAdminApproval(CLOSE_KIND, approvalId, approveIt, reason, (a) => {
    const c = must(String(a.payload.id)); const cl = closureOf(c);
    if (a.kind === CLOSE_KIND && (c.status === "Closed" || cl?.status === "Window")) throw new SodError("The company can no longer be closed as requested. Reject this request.");
    if (a.kind === CANCEL_CLOSE_KIND && (!cl || cl.status !== "Window" || (Date.now() >= cl.exportUntil && !customerHolds(c.id).length))) throw new SodError("No closure can be cancelled any more. Reject this request.");
    const held = a.kind === CLOSE_KIND ? closeHoldBlock(c.name, customerHolds(c.id)) : null; if (held) throw new SodError(`${held} Reject this request, or approve it once the hold is released.`);
  }, (a) => {
    const c = must(String(a.payload.id)); const now = Date.now(); const approvedBy = a.approvals.map((x) => x.by).join(", ");
    if (a.kind === CLOSE_KIND) {
      c.closure = { status: "Window", approvalId: a.id, approvedAt: now, exportUntil: now + CLOSE_WINDOW_MS, previousStatus: c.status, reason: String(a.payload.reason), ticket: a.ticket ?? "", requestedBy: a.requestedBy, approvedBy } satisfies DemoClosure;
      c.status = "Suspended";
      audit("customer.closing", c.name, { tenant: c.id, after: `Suspended; export window until ${new Date(now + CLOSE_WINDOW_MS).toISOString().slice(0, 10)}, then deleted; requested by ${a.requestedBy}; approved by ${approvedBy}`, categories: ["Account"] });
    } else {
      const cl = closureOf(c)!; c.status = cl.previousStatus; cl.status = "Cancelled";
      audit("customer.closure.cancelled", c.name, { tenant: c.id, after: `Status ${c.status} again; requested by ${a.requestedBy}; approved by ${approvedBy}`, categories: ["Account"] });
    }
  });
}
/** Time left in the export window (0 when none is open or it ended). */
export const closureLeft = (c: any, now = Date.now()) => { const cl = closureOf(c); return cl && cl.status === "Window" ? Math.max(0, cl.exportUntil - now) : 0; };
/** The daily job's part: each company whose window ended is deleted, after checking its approval again (approved, by someone other than the
 *  requester, at least 30 days ago). The platform log gets an entry first; invoices are kept. Returns how many were deleted. */
export function runClosureDeletion(now = Date.now()): number {
  let n = 0;
  for (const c of Object.values(CUSTOMERS) as any[]) {
    const cl = closureOf(c); if (!cl || cl.status !== "Window" || now < cl.exportUntil) continue;
    const a = getApproval(cl.approvalId);
    const by = (a?.approvals ?? []).filter((x) => !isSamePerson(x.by, a!.requestedBy));
    if (!a || a.kind !== CLOSE_KIND || a.status !== "Approved" || !by.length || c.status !== "Suspended" || customerHolds(c.id).length) continue; // deny by default; a legal hold stops the deletion
    adminLog("platform.company.deleting", c.name, { tenant: c.id, after: "Export window ended; deleting the workspace, users and settings; invoices kept", categories: ["Account"] });
    const users = USERS.filter((u) => u.custId === c.id).length;
    for (let i = USERS.length - 1; i >= 0; i--) if (USERS[i].custId === c.id) USERS.splice(i, 1);
    for (let i = TENANT_ADMINS.length - 1; i >= 0; i--) if (TENANT_ADMINS[i].custId === c.id) TENANT_ADMINS.splice(i, 1);
    c.modules = []; c.usage = { ...c.usage, seatsUsed: 0, storageGB: 0 }; c.seats = "0 / " + (c.seatLimit ?? 0);
    c.status = "Closed"; cl.status = "Deleted"; cl.deletedAt = now;
    adminLog("platform.company.deleted", c.name, { tenant: c.id, after: `${users} user(s) and the workspace deleted; ${(c.invoices ?? []).length} invoice(s) kept`, categories: ["Account"] });
    n++;
  }
  return n;
}
