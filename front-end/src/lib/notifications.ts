/* Notifications for the bell. Derived from the same in-memory data the modules show (no separate feed), so a notification can never claim something
   the register does not. Only items for modules the signed-in role may open are returned. Read state is per browser session (module state).
   Approvals (UI review v0.4 A7, B1): the decisions this person can make, from the same source as the header pill and My Work in the workspace
   (lib/approvalsWaiting.ts) and from the four-eyes requests in the Admin Console. A person is never told about a request they raised, one about
   themselves, or one only a named approver can decide. Each chip says what is true of the record ("Overdue 7d", "Failing", "Past due"); an
   issue's severity is its own. */
import { DATA } from "./data";
import { custList } from "./platform";
import { API_ON, modAllowed, roleOf } from "./rbac";
import { getModState, setModState } from "./store";
import { isOn, type NotifCat } from "./notifPrefs";
import { noticesFor } from "./accountSecurity";
import { currentAccount } from "./session";
import { approvals, type Approval } from "./approvals";
import { mayDecide } from "./approvalFlow";
import { decisionsFor } from "./approvalsWaiting";
import { isAssistedReset } from "./assistedReset";
import { overdueIssues, vendorsDue } from "./metrics";
import { getActor } from "./sod";
import { scoped } from "@/services/audits";
import { unseededMfaApprovals } from "@/services/mfa";
import { demoNoticesFor } from "./demoNotices";

export type NotifKind = "approval" | "alert";
export type NotifTone = "bad" | "warn" | "info";
export interface Notif {
  id: string;
  kind: NotifKind;
  tone: NotifTone;
  icon: string;
  title: string;
  detail: string;
  /** What is true of the record, shown as the item's chip beside an icon: "Overdue 7d", "Failing", "Past due", "Awaiting decision". */
  status: string;
  /** Route that opens the record to review. */
  path: string;
  /** Set when the signed-in person can decide this approval from the panel itself (reason and second-person rules still apply, see `lib/inboxApprovals.ts`). */
  approvalId?: string;
  /** Matrix category (ws only). Items in a category the person switched off for the bell are left out, see `lib/notifPrefs.ts`. */
  cat?: NotifCat;
}
type Space = "ws" | "admin";

/** Where each kind of Admin Console four-eyes request is decided. A kind not listed here is not offered (deny by default). */
const ADMIN_HOMES: { kind: (k: string) => boolean; mod: string; icon: string; path: (a: Approval) => string }[] = [
  { kind: (k) => k.startsWith("billing."), mod: "billing", icon: "billing", path: (a) => { const cid = String(a.subject || "").split("/")[0]; return cid ? `/admin/billing/${encodeURIComponent(cid)}` : "/admin/billing"; } },
  { kind: (k) => k.startsWith("rates."), mod: "rates", icon: "rates", path: () => "/admin/rates" },
  { kind: (k) => ["mfa-reset-admin", "password-recovery-admin"].includes(k) || isAssistedReset(k), mod: "mfa", icon: "access", path: () => "/admin/mfa" },
];

/** Admin Console requests this person can decide: write-offs and other finance changes, held rates and rate overrides, MFA resets. Deciding still
 *  needs an elevated session, which the record's page asks for; a person who could never decide one is not told about it. */
export function adminDecisionsFor(role: string): { a: Approval; mod: string; icon: string; path: string }[] {
  if (getActor().roleId !== role) return [];
  const now = Date.now();
  const pending = approvals.get().list.filter((a) => a.domain === "admin" && a.status === "Pending" && a.expiresAt > now).concat(unseededMfaApprovals(now));
  return pending.flatMap((a) => {
    const h = ADMIN_HOMES.find((x) => x.kind(a.kind));
    return h && modAllowed(role, "admin", h.mod) && mayDecide(a) ? [{ a, mod: h.mod, icon: h.icon, path: h.path(a) }] : [];
  });
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function notificationsFor(role: string, space: Space): Notif[] {
  const out: Notif[] = [];
  const can = (mod: string) => modAllowed(role, space, mod);
  // security alerts about the signed-in person's own account, in either space; they cannot be switched off in the bell
  const me = currentAccount();
  if (me) for (const n of noticesFor(me.email).slice(0, 10)) out.push({ id: `sec:${n.id}`, kind: "alert", tone: "warn", icon: "access", title: n.text, detail: new Date(n.at).toISOString().slice(0, 16).replace("T", " ") + " UTC", status: "Security", path: "/auth/security", cat: "security" });
  if (space === "ws") {
    // phase 4 (the demonstration): notices sent to this persona in this tab, such as an evidence request (production: the server's feed)
    if (!API_ON) for (const x of demoNoticesFor(roleOf(role).person)) out.push({ id: `dn:${x.id}`, kind: "alert", tone: "info", icon: "bell", title: x.text, detail: new Date(x.at).toISOString().slice(0, 16).replace("T", " ") + " UTC", status: "Notice", path: x.path ?? "/ws/work" });
    for (const d of decisionsFor(role)) {
      out.push({ id: `ap:${d.id}`, kind: "approval", tone: "info", icon: "check", title: d.title, detail: d.detail, status: "Awaiting decision", path: d.path, approvalId: d.approvalId, cat: "approvals" });
    }
    if (can("controls")) {
      const controls = scoped("controls", DATA.controls); // an external auditor: only what is shared with them
      for (const c of controls.filter((x: any) => x.status === "Fail")) {
        out.push({ id: `ctl:${c.id}`, kind: "alert", tone: "bad", icon: "controls", title: `${c.id} is failing`, detail: `${c.title}, owner ${c.owner}`, status: "Failing", path: `/ws/controls/${encodeURIComponent(c.id)}`, cat: "controls" });
      }
      const ne = controls.filter((x: any) => x.status === "Needs evidence").length;
      if (ne) out.push({ id: "ctl:needs-evidence", kind: "alert", tone: "warn", icon: "evidence", title: `${ne} control${ne === 1 ? "" : "s"} need evidence`, detail: "Collect or attach evidence before the next test", status: "Needs evidence", path: "/ws/controls", cat: "evidence" });
    }
    if (can("issues")) {
      for (const i of overdueIssues()) {
        out.push({ id: `iss:${i.id}`, kind: "alert", tone: "bad", icon: "issues", title: i.title, detail: `${i.id}, ${i.sev} severity, ${i.owner}`, status: String(i.due), path: `/ws/issues/${encodeURIComponent(i.id)}`, cat: "issues" });
      }
    }
    if (can("vendors")) {
      for (const v of vendorsDue()) {
        const overdue = /Overdue/.test(v.due);
        out.push({ id: `ven:${v.name}`, kind: "alert", tone: overdue ? "bad" : "warn", icon: "vendors", title: overdue ? `Vendor review overdue: ${v.name}` : `Vendor in review: ${v.name}`, detail: `${v.tier} tier, ${v.cat}`, status: overdue ? String(v.due) : "In review", path: `/ws/vendors/${encodeURIComponent(v.id)}`, cat: "vendors" });
      }
    }
  } else {
    for (const { a, icon, path } of adminDecisionsFor(role)) {
      const left = Math.max(0, Math.ceil((a.expiresAt - Date.now()) / 3600_000));
      out.push({ id: `ap:${a.id}`, kind: "approval", tone: "info", icon, title: a.title, detail: `${a.id}, requested by ${a.requestedBy}, ${left} h left`, status: "Awaiting decision", path });
    }
    if (can("billing")) {
      for (const c of custList().filter((x: any) => x.status === "Past due")) {
        out.push({ id: `bil:${c.id}`, kind: "alert", tone: "bad", icon: "billing", title: `${c.name} invoice is past due`, detail: "Customer billing", status: "Past due", path: `/admin/billing` });
      }
    }
  }
  return out.filter((n) => !n.cat || isOn(role, n.cat, "bell"));
}

const KEY = "shell.notifRead";
export const readIds = (): string[] => getModState<string[]>(KEY, []);
export const markRead = (ids: string[]) => setModState(KEY, Array.from(new Set([...readIds(), ...ids])));
/** Restores the read set (used by Undo on "Mark all read"). */
export const restoreRead = (ids: string[]) => setModState(KEY, ids);
export const unreadCount = (items: Notif[]): number => { const r = new Set(readIds()); return items.filter((n) => !r.has(n.id)).length; };
