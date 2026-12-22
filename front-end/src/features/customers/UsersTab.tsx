import { Chip, DataTable, Icon, StatusChip, type DTColumn, type DTRowAction } from "@/components/ui";
import { PendingApprovals } from "@/components/kit/admin/PendingApprovals";
import { useLayer } from "@/hooks/useLayer";
import { sodMessage } from "@/lib/elevation";
import { bumpData } from "@/lib/store";
import { useGo } from "@/lib/route";
import * as svc from "@/services/customers";
import { useGate } from "@/components/kit/admin/ElevateGate";
import { openActivity, openAddUser, openChangeRole, openEditUser, openRemoveUser, openSuspendUser } from "./UserForms";

type User = svc.TenantUser;

/** MFA state in the same words as the MFA Resets page: Enrolled, Reset pending, Not enrolled. */
export function MfaChip({ s }: { s: string }) {
  return s === "Reset pending" ? <Chip cls="warn" icon="clock">Reset pending</Chip> : <StatusChip s={s} />;
}

/** Prototype: usersTab, uToggle*, uBulk, uMenu, uAct (tenant user management, isolated by custId). The shared DataTable gives row select, the bulk bar and the row menu. */
export function UsersTab({ cid }: { cid: string }) {
  const L = useLayer(); const go = useGo(); const gate = useGate();
  const cust = svc.findCustomer(cid); const cn = cust ? cust.name : cid;
  const list = svc.usersFor(cid);
  const tableId = "customers-users-" + cid;

  const act = async (kind: svc.UserAction, uid: string) => {
    const u = svc.findUser(uid); if (!u) return;
    try {
      await svc.userAction(cid, uid, kind); // the service writes the audit entry
      if (kind === "resetpw") L.toast("Password reset email sent to " + u.name);
      else if (kind === "resend") L.toast("Invite resent to " + u.email);
      else if (kind === "verify") L.toast("Verification email sent to " + u.email);
      else if (kind === "logout") L.toast("All sessions revoked for " + u.name);
      else if (kind === "activate") L.toast(u.name + " reactivated");
    } catch (x) { L.toast(sodMessage(x, "That action could not be completed"), false); }
  };
  // WS3 (decision D6): no bulk actions here. "Suspend" had no server route and "Export" was demonstration-only; each user is suspended from
  // their own row (elevated, audited), and the MFA reset has its own module.

  // Mutating items are disabled with the exact reason unless elevated; read-only items (activity, MFA module link) are always available.
  const rowActions = (u: User): DTRowAction<User>[] => {
    const lock = gate.locked ? gate.title ?? null : null; const susp = u.status === "Suspended";
    return [
      { label: "Edit profile", whyNot: lock, run: () => openEditUser(L, u.id, cid) },
      { label: "Change role", whyNot: lock, run: () => openChangeRole(L, u.id, cid) },
      { label: "Request MFA reset (MFA Resets)", run: () => go("/admin/mfa") },
      { label: "Reset password", whyNot: lock, run: () => act("resetpw", u.id) },
      { label: "Resend invite", whyNot: lock, run: () => act("resend", u.id) },
      { label: "Resend email verification", whyNot: lock, run: () => act("verify", u.id) },
      { label: "Force sign-out", whyNot: lock, run: () => act("logout", u.id) },
      { label: "View activity", run: () => openActivity(L, u.id) },
      { label: susp ? "Reactivate user" : "Suspend user", whyNot: lock, run: () => (susp ? act("activate", u.id) : openSuspendUser(L, u.id, cid)) },
      { label: "Remove user", whyNot: lock, run: () => openRemoveUser(L, u.id, cid) },
    ];
  };
  const cols: DTColumn<User>[] = [
    { key: "name", header: "User", locked: true, value: (u) => u.name, render: (u) => <><div className="strong">{u.name}</div><div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{u.email}</div></> },
    { key: "role", header: "Role", value: (u) => u.role, render: (u) => u.role },
    { key: "country", header: "Location", value: (u) => u.country, render: (u) => u.country },
    { key: "status", header: "Status", value: (u) => u.status, render: (u) => <StatusChip s={u.status} /> },
    { key: "mfa", header: "MFA", value: (u) => u.mfa, render: (u) => <MfaChip s={u.mfa} /> },
    { key: "last", header: "Last active", value: (u) => u.last, render: (u) => <span style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{u.last}</span> },
  ];

  const addBtn = <button className="btn btn-primary sm" disabled={gate.locked} title={gate.title} onClick={() => openAddUser(L, cid)}><Icon name="plus" />Add user</button>;
  if (!list.length) {
    return <div className="empty"><div className="ei"><Icon name="team" /></div><h4>No users yet</h4><p>This customer has no users in the directory. Add their first user, usually the company admin.</p>{addBtn}</div>;
  }
  return (
    <>
      {/* Owner decision 2026-12-06: role changes wait here for a second elevated super admin (every customer's, each title names it). */}
      <PendingApprovals prefix={svc.USER_ROLE_KIND} title="Pending role changes" run={async (id, ok, reason) => { svc.decideUserRole(id, ok, reason); bumpData(); }} withdraw={async (id) => { svc.withdrawUserRole(id); bumpData(); }} />
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "6px 8px", marginBottom: 10 }}>
        <div style={{ flex: "1 1 220px", minWidth: 0 }}><div className="sectitle" style={{ margin: 0 }}>Directory, {cn}</div><span className="meta">Tenant {cid}</span></div>
        {addBtn}
      </div>
      <DataTable<User> id={tableId} label={`Users of ${cn}`} rows={list} rowKey={(u) => u.id} rowLabel={(u) => u.name} columns={cols} searchText={(u) => `${u.name} ${u.email} ${u.role}`}
        filters={[{ key: "status", label: "Status", options: Array.from(new Set(list.map((u) => u.status))), get: (u) => u.status }]}
        rowActions={rowActions} emptyText="No users yet." />
    </>
  );
}
