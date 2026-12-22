import { Empty, Icon, SelectList } from "@/components/ui";
import { useState } from "react";
import { LayerFoot } from "@/components/shell/LayerProvider";
import { useLayer } from "@/hooks/useLayer";
import { ADMIN_AUDIT } from "@/lib/adminAudit";
import { sodMessage } from "@/lib/elevation";
import { useGate } from "@/components/kit/admin/ElevateGate";
import { REGION_TREE } from "@/lib/platform";
import { REASON_MIN } from "@/lib/rules";
import { isEmail } from "@/lib/security";
import { bumpData, setModState } from "@/lib/store";
import * as svc from "@/services/customers";

const custName = (cid: string) => svc.findCustomer(cid)?.name || cid;

/** Prototype: uFormBody / uValid / addUser / uCreate / editUser / uSave. `uid` set = edit. */
export function UserForm({ cid, uid, close }: { cid: string; uid?: string; close: () => void }) {
  const L = useLayer(); const gate = useGate(); const u = uid ? svc.findUser(uid) : undefined; const countries = Object.keys(REGION_TREE);
  const [name, setName] = useState(u ? u.name : ""); const [email, setEmail] = useState(u ? u.email : "");
  const [role, setRole] = useState(u ? u.role : svc.USER_ROLES[0]); const [country, setCountry] = useState(u ? u.country : countries[0]);
  const [err, setErr] = useState<{ f: "name" | "email"; m: string } | null>(null);
  const fail = (f: "name" | "email", m: string) => { setErr({ f, m }); document.getElementById("uf-" + f)?.focus(); };
  const save = async () => {
    const n = name.trim(), e = email.trim();
    if (!n) { fail("name", "Enter the user's full name."); return; }
    if (!isEmail(e)) { fail("email", "Enter a valid email address, for example name@company.example."); return; }
    try {
      if (uid) { await svc.saveUser(cid, uid, { name: n, email: e, role, country }); close(); L.toast("Changes saved"); }
      else { const r = await svc.createUser(cid, { name: n, email: e, role, country }); close(); L.toast("Invite sent to " + r.email); }
    } catch (x) { L.toast(sodMessage(x, uid ? "Could not save the changes" : "Could not add the user"), false); }
  };
  return (
    <>
      {uid ? null : <p style={{ margin: "0 0 6px" }}>New user for <strong>{custName(cid)}</strong>.</p>}
      <p className="field help" style={{ margin: "0 0 10px" }}>Fields marked <span aria-hidden="true">*</span> are required.</p>
      <div className={"field" + (err?.f === "name" ? " err" : "")}><label htmlFor="uf-name">Full name <span aria-hidden="true" style={{ color: "var(--bad-ink)" }}>*</span></label><input className="input" id="uf-name" data-focus placeholder="e.g. Dana Fischer" maxLength={100} required aria-required="true" aria-invalid={err?.f === "name"} aria-describedby={err?.f === "name" ? "uf-err" : undefined} value={name} onChange={(x) => { setName(x.target.value); setErr(null); }} />
        {err?.f === "name" ? <span className="help errmsg" id="uf-err" role="alert"><Icon name="alert" /><span>{err.m}</span></span> : null}</div>
      <div className={"field" + (err?.f === "email" ? " err" : "")}><label htmlFor="uf-email">Email <span aria-hidden="true" style={{ color: "var(--bad-ink)" }}>*</span></label><input className="input" id="uf-email" type="email" placeholder="name@company.example" maxLength={254} autoComplete="off" required aria-required="true" aria-invalid={err?.f === "email"} aria-describedby={err?.f === "email" ? "uf-err" : undefined} value={email} onChange={(x) => { setEmail(x.target.value); setErr(null); }} />
        {err?.f === "email" ? <span className="help errmsg" id="uf-err" role="alert"><Icon name="alert" /><span>{err.m}</span></span> : null}</div>
      <div className="grid2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        {uid ? <div className="field"><label htmlFor="uf-role">Role</label><input className="input" id="uf-role" readOnly value={role} aria-describedby="uf-role-h" /><span className="help" id="uf-role-h">Change it with Change role: a second elevated super admin approves.</span></div>
          : <div className="field"><label htmlFor="uf-role">Role</label><SelectList className="select" id="uf-role" value={role} onChange={(x) => setRole(x.target.value)}>{svc.USER_ROLES.map((r) => <option key={r}>{r}</option>)}</SelectList></div>}
        <div className="field"><label htmlFor="uf-country">Country</label><SelectList className="select" id="uf-country" value={country} onChange={(x) => setCountry(x.target.value)}>{countries.map((c) => <option key={c}>{c}</option>)}</SelectList></div>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={save} disabled={gate.locked} title={gate.title}>{uid ? "Save changes" : "Add user"}</button></LayerFoot>
    </>
  );
}
export const openAddUser = (L: ReturnType<typeof useLayer>, cid: string) => { setModState("customers.tab", "users"); L.openModal("Add user", (close) => <UserForm cid={cid} close={close} />); };
export const openEditUser = (L: ReturnType<typeof useLayer>, uid: string, cid: string) => { const u = svc.findUser(uid); if (!u) return; L.openModal("Edit " + u.name, (close) => <UserForm cid={cid} uid={uid} close={close} />); };

/** Prototype: uChangeRole / uDoRole. Owner decision 2026-12-06: a request with a reason that a different elevated super admin approves
 *  (Pending approvals on the Users tab); the service checks every rule. */
function RoleForm({ cid, uid, close }: { cid: string; uid: string; close: () => void }) {
  const L = useLayer(); const gate = useGate(); const u = svc.findUser(uid); const [role, setRole] = useState(u ? u.role : svc.USER_ROLES[0]); const [reason, setReason] = useState("");
  const why = gate.locked ? "Elevate to make changes: this needs an active elevated session." : u && role === u.role ? "Choose a different role." : reason.trim().length < REASON_MIN ? `Give a reason of at least ${REASON_MIN} characters to send for approval.` : "";
  const go = async () => {
    try { await svc.requestUserRole(cid, uid, role, reason); close(); bumpData(); L.toast("Role change sent for approval by a second super admin"); }
    catch (x) { L.toast(sodMessage(x, "Could not send the role change"), false); }
  };
  return (
    <>
      {u ? <p style={{ margin: "0 0 10px" }}><strong>{u.name}</strong> at {custName(cid)} has the {u.role} role.</p> : null}
      <div className="field"><label htmlFor="uf-role2">New role</label><SelectList className="select" id="uf-role2" value={role} onChange={(x) => setRole(x.target.value)}>{svc.USER_ROLES.map((r) => <option key={r}>{r}</option>)}</SelectList></div>
      <div className="field"><label htmlFor="uf-role-why">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="uf-role-why" maxLength={300} value={reason} onChange={(x) => setReason(x.target.value)} /></div>
      <p className="field help">A second elevated super admin approves the change within 24 hours; you cannot approve your own request. It takes effect at the user&apos;s next sign-in. The request, the decision and the change are written to the audit log.</p>
      {why ? <p className="field help" id="uf-role-block" style={{ margin: "10px 0 0" }}>{why}</p> : null}
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" onClick={go} disabled={!!why} aria-describedby={why ? "uf-role-block" : undefined} title={gate.title}>Send for approval</button></LayerFoot>
    </>
  );
}
export const openChangeRole = (L: ReturnType<typeof useLayer>, uid: string, cid: string) => { const u = svc.findUser(uid); if (!u) return; L.openModal("Change role", (close) => <RoleForm cid={cid} uid={uid} close={close} />); };

/** Prototype: uRemove / uDoRemove. */
function RemoveBody({ cid, uid, close }: { cid: string; uid: string; close: () => void }) {
  const L = useLayer(); const gate = useGate(); const u = svc.findUser(uid);
  const go = async () => {
    try {
      await svc.removeUser(cid, uid);
      close(); L.toast("User removed");
    } catch (x) { L.toast(sodMessage(x, "Could not remove the user"), false); }
  };
  if (!u) return <p className="sub" style={{ margin: 0 }}>User not found.</p>;
  return (
    <>
      <p style={{ margin: "0 0 4px" }}>This removes <strong>{u.name}</strong> ({u.email}) from <strong>{custName(cid)}</strong> and revokes their access immediately.</p>
      <p className="sub" style={{ margin: 0 }}>Audit history is retained. This cannot be undone in the demo.</p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-danger" onClick={go} disabled={gate.locked} title={gate.title}>Remove user</button></LayerFoot>
    </>
  );
}
export const openRemoveUser = (L: ReturnType<typeof useLayer>, uid: string, cid: string) => { const u = svc.findUser(uid); if (!u) return; L.openModal("Remove " + u.name + "?", (close) => <RemoveBody cid={cid} uid={uid} close={close} />); };

/** Suspending says what it does first (and when the person is the customer's only active Company Admin); it can be undone from the toast,
 *  which reactivates through the same service call (elevation checked and audited again). Cancel has the first focus. */
function SuspendBody({ cid, uid, close }: { cid: string; uid: string; close: () => void }) {
  const L = useLayer(); const gate = useGate(); const u = svc.findUser(uid);
  if (!u) return <p className="sub" style={{ margin: 0 }}>User not found.</p>;
  const onlyAdmin = u.role === "Company Admin" && u.status !== "Suspended" && !svc.usersFor(cid).some((x) => x.id !== u.id && x.role === "Company Admin" && x.status !== "Suspended");
  const reactivate = async () => {
    try { await svc.userAction(cid, uid, "activate"); L.toast(u.name + " reactivated"); }
    catch (x) { L.toast(sodMessage(x, "Could not reactivate the user"), false); }
  };
  const go = async () => {
    try {
      await svc.userAction(cid, uid, "suspend"); // the service writes the audit entry
      close(); L.toast(u.name + " suspended", "ok", { action: { label: "Undo", run: reactivate } });
    } catch (x) { L.toast(sodMessage(x, "Could not suspend the user"), false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 4px" }}><strong>{u.name}</strong> ({u.email}) cannot sign in to <strong>{custName(cid)}</strong> while suspended. Their account and history are kept.</p>
      {onlyAdmin ? <p className="field help" role="note" style={{ margin: "8px 0 0", color: "var(--warn-ink)" }}><Icon name="alert" /> {u.name} is the only Company Admin of {custName(cid)}. Until they are reactivated, nobody there can manage its users or settings.</p> : null}
      <p className="sub" style={{ margin: "8px 0 0" }}>You can reactivate them at any time.</p>
      <LayerFoot><button className="btn btn-secondary" data-focus onClick={close}>Cancel</button><button className="btn btn-danger" onClick={go} disabled={gate.locked} title={gate.title}>Suspend user</button></LayerFoot>
    </>
  );
}
export const openSuspendUser = (L: ReturnType<typeof useLayer>, uid: string, cid: string) => { const u = svc.findUser(uid); if (!u) return; L.openModal(`Suspend ${u.name}?`, (close) => <SuspendBody cid={cid} uid={uid} close={close} />); };

/** Prototype: uActivity (last 8 admin-log entries whose object mentions the user's name, newest first). */
export function openActivity(L: ReturnType<typeof useLayer>, uid: string) {
  const u = svc.findUser(uid); if (!u) return;
  const rows = ADMIN_AUDIT.filter((l) => l.object.includes(u.name)).slice().reverse().slice(0, 8);
  L.openModal("View activity", <>
    <p style={{ margin: "0 0 10px" }}><strong>{u.name}</strong> ({u.email}), latest platform events.</p>
    {rows.length ? (
      <div className="tbl-wrap"><table className="tbl"><thead><tr><th scope="col">When (UTC)</th><th scope="col">Action</th><th scope="col">Detail</th></tr></thead>
        <tbody>{rows.map((l) => <tr key={l.seq}><td style={{ color: "var(--muted)" }} className="num">{l.at}</td><td className="num">{l.action}</td><td>{l.object}</td></tr>)}</tbody></table></div>
    ) : <Empty compact icon="log" title="No recent platform events recorded for this user" />}
  </>);
}
