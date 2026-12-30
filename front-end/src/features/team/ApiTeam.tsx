import { useEffect, useState } from "react";
import { managerBlock } from "@/lib/managers";
import { Chip, DataTable, Empty, Icon, Listbox, Page, Segmented, StatusChip, type DTColumn, Avatar, Skeleton, RowActions, Select } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { CUSTOM_BOUNDS, LOCKOUT, type LockoutPreset } from "@/lib/accountSecurity";
import { parseJoinDomains } from "@/lib/emailDomains";
import { apiMessage, notSentText, RequestsTable, utcMin } from "@/components/kit/serverRequests";
import { ASSIGNABLE_ROLES, ASSISTED_NOTE, DESIGNATION_LABEL, grantNeedsSecondAdmin, isAssignableRole, isBillingRole, REASON_MIN, reasonBlock, roleChangeNeedsSecondAdmin, ROLE_LABEL } from "@/lib/rules";
import { bumpData, setModState, useApp, useData, useModState } from "@/lib/store";
import * as svc from "@/services/team";
import { ApiSupportAccess } from "./ApiSupportAccess";
import { ApiRetention } from "./ApiRetention";
import { ApiTrustedNetworks } from "./ApiTrustedNetworks";
import { ApiSsoDomains } from "./ApiSsoDomains";
import { ApiSsoConnection } from "./ApiSsoConnection";
import { ApiScimProvisioning } from "./ApiScimProvisioning";
import { UploadLimit } from "./UploadLimit";
import { ExportPermissions } from "./ExportPermissions";
import { PolicyWindow } from "./PolicyWindow";
import { VendorRules } from "./VendorRules";
import { useTableExport } from "@/components/kit/TableExport";
import { TimeZoneSetting } from "./TimeZoneSetting";
import { tabNamed, useNameRecord } from "@/lib/recordName";
import { useRoute, useRouteAgain } from "@/lib/route";
import { unlessTyped } from "@/lib/unlessTyped";
import { JoinRequests } from "./JoinRequests";
import { Governance } from "./Governance";
import { openResume, openSuspend } from "./suspend";
import { Duties } from "./Duties";
import { WhileClosing } from "@/components/kit/ClosingBanner";

/* Team & Rules in production (NEXT_PUBLIC_API_MODE=http): only what the server holds for the session's company. Members and requests to join
   come from the server, which scopes them to the company and decides who may see them; the account lockout is the company's own setting. Role
   changes and invitations go through the server's four-eyes engine (slice 2c): admin and owner need a second admin's approval, shown under
   Requests. Support access (slice 3b) is the company's read-only, revocable grant to Selvara support, with every session it allowed. The other settings move here when their server slice ships (docs/architecture/BACKEND_FOUNDATION.md). */

const VIEWS: [string, string][] = [["members", "Members"], ["duties", "Duties"], ["invitations", "Invitations"], ["requests", "Requests"], ["signin", "Sign-in protection"], ["sso", "Single sign-on"], ["scim", "Provisioning"], ["retention", "Retention"], ["uploads", "Uploads"], ["exports", "Export permissions"], ["vendors", "Vendor rules"], ["policies", "Policy approvals"], ["governance", "Governance"], ["timezone", "Time zone"], ["support", "Support access"]];
/** Guided-tour hooks on the tabs the tour points at (data/tours/ws-settings.ts). */
const TAB_TOUR: Record<string, string> = { vendors: "team-vendor-rules", policies: "team-policy-window" };
const roleName = (id: string) => ROLE_LABEL[id] ?? id;
/** The server's own words for a refusal (it never sends internal details); anything else gets the fallback. */
const why = apiMessage;
const utc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function ApiTeam() {
  const manage = useApp((s) => s.role) === "admin";
  const company = useApp((s) => s.company);
  const [v, setV] = useModState<string>("team.api.view", "members");
  const { param } = useRoute(); const again = useRouteAgain();
  useEffect(() => { if (param && VIEWS.some((x) => x[0] === param)) setModState("team.api.view", param); }, [param, again]); // a link to one tab (phase 3c-1c: /ws/team/exports)
  const exportReq = useTableExport("approvals"); // phase 3c-1: the four-eyes requests, step-up by default
  const view = VIEWS.some((x) => x[0] === v) ? v : "members";
  useNameRecord(...tabNamed(VIEWS, param, view));
  if (!manage) return <Page mod="team"><Empty icon="alert" title="Not available for your role">Team &amp; Rules is for company admins.</Empty></Page>;
  return (
    <Page mod="team" sub={company ? `People and sign-in settings of ${company.name}` : undefined}>
      <div className="card">
        <div className="c-head" style={{ padding: "0 8px" }}><div className="tabs" role="tablist" aria-label="Team and rules" data-tour="team-views">{VIEWS.map((x) => <button key={x[0]} className="tab" role="tab" data-tour={x[0] === "requests" ? "team-approvals" : TAB_TOUR[x[0]]} aria-selected={view === x[0]} onClick={() => setV(x[0])}>{x[1]}</button>)}</div></div>
        <div className={`c-body ${view === "members" ? "flush" : ""} scroll`} style={view === "members" ? { padding: 0 } : undefined} data-tour="team-body">
          {view === "members" ? <Members /> : view === "invitations" ? <Invitations /> : view === "requests" ? <RequestsTable id="team-requests-api" load={svc.listApprovals} decide={svc.decideRequest} exportAs={exportReq} note="Granting or inviting an admin, owner or Billing admin, adding Compliance Lead, Risk Committee member or Internal Auditor, transferring the Company Owner role, and resuming a suspended person with privileged access, need a second admin. Nobody approves their own request or a request about themselves. With no second admin, Selvara platform staff decide people requests (they see the request only), except resuming someone: appoint another admin first. A request expires after 72 hours." /> : view === "signin" ? <SignIn /> : view === "sso" ? <><ApiSsoDomains /><ApiSsoConnection /></> : view === "scim" ? <ApiScimProvisioning /> : view === "retention" ? <ApiRetention /> : view === "uploads" ? <WhileClosing><UploadLimit manage /></WhileClosing> : view === "exports" ? <ExportPermissions manage /> : view === "vendors" ? <VendorRules manage /> : view === "policies" ? <WhileClosing><PolicyWindow manage /></WhileClosing> : view === "duties" ? <WhileClosing><Duties /></WhileClosing> : view === "governance" ? <WhileClosing><GovernanceView /></WhileClosing> : view === "timezone" ? <WhileClosing><TimeZoneSetting manage /></WhileClosing> : <ApiSupportAccess />}
        </div>
      </div>
    </Page>
  );
}

/** The governance tab needs the members for the Company Owner's delegate list. */
function GovernanceView() {
  const v = useData(); const [m, setM] = useState<svc.MemberRow[] | null>(null);
  useEffect(() => { let on = true; svc.listMembers().then((x) => { if (on) setM(x); }, () => { if (on) setM([]); }); return () => { on = false; }; }, [v]);
  return <Governance members={m} />;
}

function Members() {
  const v = useData();
  const [rows, setRows] = useState<svc.MemberRow[] | null>(null); const [err, setErr] = useState("");
  const L = useLayer(); const exportMembers = useTableExport("team-members");
  useEffect(() => { let on = true; svc.listMembers().then((x) => { if (on) { setRows(x); setErr(""); } }, (e) => { if (on) setErr(why(e, "Could not load the members")); }); return () => { on = false; }; }, [v]);
  const nameOf = (id: string | null | undefined) => rows?.find((x) => x.id === id)?.name ?? "";
  const facts = (rows ?? []).map((x) => ({ userId: x.id, role: x.role, status: x.status, manager: x.manager ?? null }));
  const cols: DTColumn<svc.MemberRow>[] = [
    { key: "name", header: "Member", value: (m) => m.name, locked: true, render: (m) => <span className="person"><Avatar name={m.name} /><span className="strong">{m.name}</span></span> },
    { key: "email", header: "Work email", value: (m) => m.email, render: (m) => m.email },
    { key: "role", header: "Workspace role", value: (m) => roleName(m.role), render: (m) => roleName(m.role) },
    { key: "ownership", header: "Ownership", width: 120, value: (m) => (m.designation ? DESIGNATION_LABEL[m.designation] : ""), render: (m) => (m.designation ? <Chip cls={m.designation === "owner" ? "ok" : "info"} icon="shieldcheck">{m.designation === "owner" ? "Owner" : "Deputy"}</Chip> : <span style={{ color: "var(--muted)" }} aria-label="None">–</span>) },
    { key: "status", header: "Status", value: (m) => m.status, render: (m) => (m.status === "Pending" ? <Chip cls="warn" icon="clock">Pending</Chip> : m.suspended ? <span title={`Since ${utc(m.suspended.at)}: ${m.suspended.reason}`}><StatusChip s="Suspended" /></span> : <StatusChip s={m.status} />) },
    { key: "since", header: "Since", value: (m) => m.since, render: (m) => <span className="num">{utc(m.since)}</span> },
    { key: "manager", header: "Manager", value: (m) => nameOf(m.manager), render: (m) => (m.manager ? nameOf(m.manager) : <span style={{ color: "var(--muted)" }}>None</span>) },
    { key: "act", header: "Actions", render: (m) => <WhileClosing>{m.status === "Suspended" ? <RowActions of={m.name} actions={[{ label: "Resume", icon: "play", name: `Resume: ${m.name}`, run: () => openResume(L, { ...m, reason: m.suspended?.reason }) }]} /> : m.status !== "Active" ? null : (
      <RowActions of={m.name} actions={[
        ...(!m.me ? [{ label: "Change role", icon: "edit" as const, name: `Change role: ${m.name}`, run: () => L.openModal("Change role", (close) => <RoleForm m={m} close={close} />) }] : []),
        ...(managerBlock(facts, m.id, null) ? [] : [{ label: "Set manager", icon: "users" as const, name: `Set manager: ${m.name}`, run: () => L.openModal("Set manager", (close) => <ManagerForm m={m} members={rows ?? []} close={close} />) }]),
        ...(!m.me ? [{ label: "Suspend", icon: "pause" as const, name: `Suspend: ${m.name}`, whyNot: m.designation === "owner" ? "The Company Owner cannot be suspended. Transfer the role first." : null, run: () => openSuspend(L, { ...m, lastOther: grantNeedsSecondAdmin(m.role) && !(rows ?? []).some((x) => x.role === "admin" && x.status === "Active" && !x.me && x.id !== m.id) }) }] : []),
      ]} />)}</WhileClosing> },
  ];
  return (
    <>
      <div style={{ padding: 12 }}><JoinRequests manage />{rows ? <OwnerPanel members={rows} /> : null}</div>
      {err ? <p className="errmsg errmsg-inherit" role="alert" style={{ padding: "0 12px" }}><Icon name="alert" /><span>{err}</span></p> : null}
      {rows ? (
        <DataTable<svc.MemberRow> id="team-members-api" label="Members" rows={rows} rowKey={(m) => m.id} columns={cols} searchText={(m) => `${m.name} ${m.email} ${roleName(m.role)}`}
          filters={[{ key: "role", label: "Workspace role", options: Array.from(new Set(rows.map((m) => roleName(m.role)))), get: (m) => roleName(m.role) }]} export={exportMembers} />
      ) : err ? null : <p style={{ padding: 12, color: "var(--muted)" }}>Loading members…</p>}
    </>
  );
}

/* ---------- Company Owner and deputy (migration 0034; SOD_MATRIX section 23) ---------- */
/** Who is Company Owner and deputy. The owner appoints the deputy and can ask to transfer the role; the server checks every rule. */
function OwnerPanel({ members }: { members: svc.MemberRow[] }) {
  const v = useData(); const L = useLayer();
  const [o, setO] = useState<svc.OwnerInfo | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.ownerInfo().then((x) => { if (on) { setO(x); setErr(""); } }, (e) => { if (on) setErr(why(e, "Could not load the Company Owner")); }); return () => { on = false; }; }, [v]);
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!o) return null;
  const name = (id: string | null) => members.find((m) => m.id === id)?.name ?? "No one";
  const admins = members.filter((m) => m.role === "admin" && m.status === "Active");
  return (
    <section aria-labelledby="owner-h" className="card" style={{ marginTop: 12, padding: 12 }}>
      <h3 id="owner-h" style={{ margin: "0 0 6px" }}>Company Owner</h3>
      <p style={{ margin: "0 0 4px" }}><Icon name="shieldcheck" /> <strong>{name(o.owner)}</strong> is {DESIGNATION_LABEL.owner}{o.you === "owner" ? " (you)" : ""}. {o.deputy ? <>Deputy: <strong>{name(o.deputy)}</strong>{o.you === "deputy" ? " (you)" : ""}.</> : "No deputy."}</p>
      <p className="field help" style={{ margin: "0 0 8px" }}>The Company Owner is a Company Admin who appoints the deputy and hands the role over. If the owner leaves, the deputy takes over, otherwise the longest-serving admin.</p>
      {o.pending ? <p style={{ margin: "0 0 8px" }}><Chip cls="warn" icon="clock">Pending</Chip> Transfer to {o.pending.toName}, {o.pending.assisted ? "decided by Selvara platform staff" : "approved by another admin"} (Requests).</p> : null}
      {o.you === "owner" ? (
        <WhileClosing><div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="btn btn-secondary sm" onClick={() => L.openModal("Deputy Company Owner", (close) => <DeputyForm o={o} admins={admins} close={close} />)}><Icon name="edit" />{o.deputy ? "Change deputy" : "Appoint deputy"}</button>
          <button className="btn btn-secondary sm" disabled={!!o.pending || admins.length < 2} title={admins.length < 2 ? "Make another member an admin first." : undefined} onClick={() => L.openModal("Transfer the Company Owner role", (close) => <TransferForm admins={admins.filter((m) => m.id !== o.owner)} close={close} />)}><Icon name="swap" />Transfer role</button>
        </div></WhileClosing>
      ) : null}
    </section>
  );
}
function DeputyForm({ o, admins, close }: { o: svc.OwnerInfo; admins: svc.MemberRow[]; close: () => void }) {
  const L = useLayer();
  const [pick, setPick] = useState(o.deputy ?? ""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const options = [{ value: "", label: "No deputy" }, ...admins.filter((m) => m.id !== o.owner).map((m) => ({ value: m.id, label: m.name }))];
  const go = async () => {
    if (busy) return; setBusy(true);
    try { await svc.setDeputy(pick || null); close(); bumpData(); L.toast(pick ? `${admins.find((m) => m.id === pick)?.name ?? "The admin"} is now ${DESIGNATION_LABEL.deputy}` : "The deputy was removed"); }
    catch (e) { setErr(why(e, "Could not change the deputy")); setBusy(false); }
  };
  return (
    <>
      <div className="field"><label htmlFor="dep-pick">Deputy</label>
        <Listbox id="dep-pick" label="Deputy" value={pick} onChange={(x) => { setPick(x); setErr(""); }} invalid={!!err} describedBy="dep-help dep-err" options={options} /></div>
      <p className="field help" id="dep-help">Only another active Company Admin can be the deputy. It gives no extra rights: the deputy becomes Company Owner if you leave. Every admin is told.</p>
      <p className="field help errmsg" id="dep-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || pick === (o.deputy ?? "")} onClick={go}>Save</button>
      </LayerFoot>
    </>
  );
}
function TransferForm({ admins, close }: { admins: svc.MemberRow[]; close: () => void }) {
  const L = useLayer();
  const [pick, setPick] = useState(admins[0]?.id ?? ""); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    const short = reasonBlock(reason.trim()); if (short) { setErr(short); return; }
    setBusy(true);
    try {
      const r = await svc.transferOwner(pick, reason.trim()); close(); bumpData();
      L.toast(r.assisted ? "Request sent to Selvara platform staff: no third admin can approve it (Requests)" : "Request sent: another admin approves the transfer (Requests)");
    } catch (e) { setErr(why(e, "Could not ask for the transfer")); setBusy(false); }
  };
  return (
    <>
      <div className="field"><label htmlFor="tr-pick">New Company Owner</label>
        <Listbox id="tr-pick" label="New Company Owner" value={pick} onChange={(x) => { setPick(x); setErr(""); }} describedBy="tr-help" options={admins.map((m) => ({ value: m.id, label: m.name }))} /></div>
      <div className="field"><label htmlFor="tr-reason">Reason (at least {REASON_MIN} characters)</label>
        <textarea className="input" id="tr-reason" rows={3} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby="tr-help tr-err" /></div>
      <p className="field help" id="tr-help">Another admin approves it (never you or the new owner). With no third admin, Selvara platform staff decide it. You stay a Company Admin.</p>
      <p className="field help errmsg" id="tr-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !pick} onClick={go}>Request transfer</button>
      </LayerFoot>
    </>
  );
}

/** Gap G4 (migration 0044): a member's manager, told when the member's work is overdue. It grants nothing; the server checks the same rule. */
function ManagerForm({ m, members, close }: { m: svc.MemberRow; members: svc.MemberRow[]; close: () => void }) {
  const L = useLayer();
  const [to, setTo] = useState(m.manager ?? ""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const facts = members.map((x) => ({ userId: x.id, role: x.role, status: x.status, manager: x.manager ?? null }));
  const options = [{ value: "", label: "No manager" }, ...members.filter((x) => x.status === "Active" && x.id !== m.id).map((x) => {
    const why = managerBlock(facts, m.id, x.id); return { value: x.id, label: x.name, ...(why ? { disabled: why } : {}) };
  })];
  const go = async () => {
    if (busy) return; setBusy(true);
    try { await svc.setManager(m.id, to || null); close(); bumpData(); L.toast(to ? `${members.find((x) => x.id === to)?.name ?? "The manager"} is now ${m.name}'s manager` : `${m.name} has no manager now`); }
    catch (e) { setErr(why(e, "Could not set the manager")); setBusy(false); }
  };
  return (
    <>
      <div className="field"><label htmlFor="mf-manager">Manager of {m.name}</label>
        <Listbox id="mf-manager" label={`Manager of ${m.name}`} value={to} onChange={(v) => { setTo(v); setErr(""); }} invalid={!!err} describedBy="mf-help mf-err" options={options} /></div>
      <p className="field help" id="mf-help">Told when {m.name}&apos;s work is overdue: a control test past due, a policy not acknowledged. Gives no access. Applies at once and is recorded in the audit log.</p>
      <p className="field help errmsg" id="mf-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || to === (m.manager ?? "")} onClick={go}>Save</button>
      </LayerFoot>
    </>
  );
}

function RoleForm({ m, close }: { m: svc.MemberRow; close: () => void }) {
  const L = useLayer();
  const [role, setRole] = useState(m.role); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const needsSecond = roleChangeNeedsSecondAdmin(m.role, role); // same rule as the server's role change
  const go = async () => {
    if (busy) return; setBusy(true);
    try {
      const r = await svc.changeRole(m.id, role); close(); bumpData();
      L.toast(r.assisted ? `Request sent to Selvara platform staff: your company has no second admin to approve the change to ${roleName(role)} for ${m.name} (Requests)`
        : r.pending ? `Request sent: a second admin approves the change to ${roleName(role)} for ${m.name} (Requests)` : `${m.name} is now ${roleName(role)}${r.warning ? `. ${r.warning}` : ""}`);
    } catch (e) { setErr(why(e, "Could not change the role")); setBusy(false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 10px" }}><strong>{m.name}</strong> has the {roleName(m.role)} role.</p>
      <div className="field"><label htmlFor="rf-role">Workspace role</label>
        {/* G1: the shared listbox opens under the field, never over the dialog. G3: every role a member can hold is listed; one that cannot be
            assigned here (a Trust Center visitor joins by request, not by role change) shows why. */}
        <Listbox id="rf-role" label="Workspace role" value={role} onChange={(v) => { setRole(v); setErr(""); }} invalid={!!err} describedBy="rf-help rf-err"
          options={[...ASSIGNABLE_ROLES.map((r) => ({ value: r as string, label: roleName(r) })),
            ...(isAssignableRole(m.role) ? [] : [{ value: m.role, label: roleName(m.role), disabled: m.role === "vendor" ? "Current role. It cannot be given by a role change: vendor contacts answer through the vendor portal." : "Current role. It cannot be given by a role change: the person joins this way through a Trust Center request." }])]} /></div>
      <p className="field help" id="rf-help">{!needsSecond ? "Applies at once. Recorded in the audit log with your name."
        : isBillingRole(role) ? "Giving the Billing admin role needs a second admin's approval. The change applies when they approve."
        : "Giving or taking away the admin or owner role needs a second admin's approval. The change applies when they approve."}</p>
      <p className="field help errmsg" id="rf-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || role === m.role} onClick={go}>{needsSecond ? "Request change" : "Change role"}</button>
      </LayerFoot>
    </>
  );
}

function Invitations() {
  const v = useData(); const L = useLayer(); const exportInv = useTableExport("team-invitations");
  const [rows, setRows] = useState<svc.InvitationItem[] | null>(null); const [err, setErr] = useState("");
  const [email, setEmail] = useState(""); const [role, setRole] = useState("employee"); const [ferr, setFerr] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { let on = true; svc.listInvitations().then((x) => { if (on) { setRows(x); setErr(""); } }, (e) => { if (on) setErr(why(e, "Could not load the invitations")); }); return () => { on = false; }; }, [v]);
  const send = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy) return; setBusy(true); setFerr("");
    try {
      const r = await svc.invite(email, role); bumpData(); const to = email.trim().toLowerCase(); setEmail(unlessTyped(email, ""));
      if (r.assisted) L.toast(`Request sent to Selvara platform staff: ${ASSISTED_NOTE}`);
      else if (r.pending) L.toast(`Request sent: a second admin approves inviting ${to} as ${roleName(role)} (Requests)`);
      else if (r.emailed) L.toast(`Invitation emailed to ${to}`);
      else L.toast(notSentText(to, r.mail), false);
    } catch (x) { setFerr(why(x, "Could not create the invitation")); }
    setBusy(false);
  };
  const newLink = async (i: svc.InvitationItem) => {
    try { const r = await svc.inviteLink(i.id); bumpData(); if (r.emailed) L.toast(`A new invitation was emailed to ${i.email}`); else L.toast(notSentText(i.email, r.mail), false); }
    catch (x) { L.toast(why(x, "Could not send the invitation"), false); }
  };
  const revoke = async (i: svc.InvitationItem) => { try { await svc.revokeInvite(i.id); bumpData(); L.toast(`Invitation for ${i.email} revoked`); } catch (x) { L.toast(why(x, "Could not revoke the invitation"), false); } };
  const chip = (s: string) => (s === svc.LINK_NOT_SENT ? <Chip cls="bad" icon="alert">{s}</Chip> : s === "Pending" ? <Chip cls="warn" icon="clock">Pending</Chip> : <StatusChip s={s} />);
  const cols: DTColumn<svc.InvitationItem>[] = [
    { key: "email", header: "Email", value: (i) => i.email, locked: true, render: (i) => <span className="strong">{i.email}</span> },
    { key: "role", header: "Role", value: (i) => roleName(i.role), render: (i) => roleName(i.role) },
    { key: "status", header: "Status", value: (i) => svc.invitationLabel(i), render: (i) => chip(svc.invitationLabel(i)) },
    { key: "by", header: "Invited by", value: (i) => i.invitedBy, render: (i) => i.invitedBy },
    { key: "exp", header: "Expires", value: (i) => i.expiresAt, render: (i) => <span className="num">{utcMin(i.expiresAt)}</span> },
    { key: "act", header: "Actions", render: (i) => (i.status === "Pending" ? (<WhileClosing>
      <RowActions of={i.email} actions={[
        { label: i.linkAt ? "Send again" : "Send invitation", icon: "refresh", name: `${i.linkAt ? "Send again" : "Send invitation"}: ${i.email}`, run: () => newLink(i) },
        { label: "Revoke", icon: "x", name: `Revoke: ${i.email}`, run: () => revoke(i) },
      ]} /></WhileClosing>) : null) },
  ];
  return (
    <>
      <WhileClosing><form onSubmit={send} noValidate data-tour="team-invite" style={{ display: "grid", gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr) auto", gap: 8, alignItems: "end", maxWidth: 720 }}>
        <div className="field" style={{ margin: 0 }}><label htmlFor="iv-email">Work email</label><input className="input" id="iv-email" type="email" autoComplete="off" maxLength={254} value={email} onChange={(e) => { setEmail(e.target.value); setFerr(""); }} aria-invalid={!!ferr} aria-describedby="iv-help iv-err" /></div>
        <div className="field" style={{ margin: 0 }}><label htmlFor="iv-role">Role</label><Select id="iv-role" value={role} onChange={(e) => setRole(e.target.value)}>{ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{roleName(r)}</option>)}</Select></div>
        <button type="submit" className="btn btn-primary" disabled={busy}>Invite</button>
      </form></WhileClosing>
      <p className="field help" id="iv-help">Selvara emails the person an invitation link. It works once, only for that email address, for 72 hours. {grantNeedsSecondAdmin(role) ? "Admin, owner and Billing admin invitations need a second admin's approval first; the invitation is emailed when they approve it." : ""}</p>
      <p className="field help errmsg" id="iv-err" role="alert" style={{ display: ferr ? "flex" : "none" }}><Icon name="alert" /><span>{ferr}</span></p>
      {err ? <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p> : null}
      {rows ? (rows.length ? <DataTable<svc.InvitationItem> id="team-invitations-api" label="Invitations" rows={rows} rowKey={(i) => i.id} columns={cols} searchText={(i) => `${i.email} ${roleName(i.role)} ${svc.invitationLabel(i)}`} export={exportInv} />
        : <Empty compact icon="team" title="No invitations yet" />) : err ? null : <p style={{ color: "var(--muted)" }}>Loading invitations…</p>}
    </>
  );
}

const ruleNote = (l: svc.Lockout) => (l.preset === "custom" && l.custom ? `${l.custom.attempts} failed attempts lock the account for ${l.custom.minutes} minutes` : (LOCKOUT[l.preset as keyof typeof LOCKOUT] ?? LOCKOUT.standard).note);

function SignIn() {
  const L = useLayer();
  const [cur, setCur] = useState<svc.Lockout | null>(null); const [shown, setShown] = useState<LockoutPreset>("standard");
  const [att, setAtt] = useState(String(CUSTOM_BOUNDS.attempts[0] + 2)); const [mins, setMins] = useState("30"); const [cerr, setCerr] = useState(""); const [err, setErr] = useState("");
  const load = (sent?: { att: string; mins: string; shown: LockoutPreset }) => svc.getLockout().then((l) => { const p = l.preset as LockoutPreset; setCur(l); setShown(sent ? unlessTyped(sent.shown, p) : p); if (l.custom) { const a = String(l.custom.attempts), m = String(l.custom.minutes); setAtt(sent ? unlessTyped(sent.att, a) : a); setMins(sent ? unlessTyped(sent.mins, m) : m); } setErr(""); }, (e) => setErr(why(e, "Could not load the setting")));
  useEffect(() => { void load(); }, []);
  const pick = async (p: LockoutPreset) => {
    setShown(p); setCerr(""); if (p === "custom") return; // Custom applies on Save
    try { await svc.setLockoutPreset(p); await load({ att, mins, shown: p }); L.toast("Account lockout: " + LOCKOUT[p as keyof typeof LOCKOUT].label); } catch (e) { L.toast(why(e, "Could not change the lockout"), false); await load({ att, mins, shown: p }); }
  };
  const saveCustom = async (e: React.FormEvent) => {
    e.preventDefault(); setCerr("");
    try { await svc.setLockoutPreset("custom", { attempts: Number(att), minutes: Number(mins) }); await load({ att, mins, shown: "custom" }); L.toast("Account lockout saved"); } catch (x) { setCerr(why(x, "Could not save the custom lockout")); }
  };
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!cur) return <Skeleton />;
  return (
    <>
      <div className="sectitle" style={{ marginTop: 0 }}>Account lockout</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>How many failed sign-ins lock an account in this company, and for how long. Now: {ruleNote(cur)}. Choose PCI DSS v4 if you handle card data, or Custom to match your regulator or internal policy ({CUSTOM_BOUNDS.attempts[0]} to {CUSTOM_BOUNDS.attempts[1]} attempts, {CUSTOM_BOUNDS.minutes[0]} to {CUSTOM_BOUNDS.minutes[1]} minutes). A person who belongs to several companies gets the strictest of their companies&apos; settings; platform accounts always use Strict. Every change is audited.</p>
      <WhileClosing><Segmented<LockoutPreset> label="Account lockout" value={shown} onChange={pick} options={[...(Object.keys(LOCKOUT) as LockoutPreset[]).map((k) => ({ value: k, label: LOCKOUT[k as keyof typeof LOCKOUT].label })), { value: "custom" as LockoutPreset, label: "Custom" }]} />
      {shown === "custom" ? (
        <form onSubmit={saveCustom} noValidate style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 8, alignItems: "end", marginTop: 8, maxWidth: 520 }}>
          <div className="field" style={{ margin: 0 }}><label htmlFor="alk-att">Failed attempts</label><input className="input num" id="alk-att" type="number" min={CUSTOM_BOUNDS.attempts[0]} max={CUSTOM_BOUNDS.attempts[1]} value={att} onChange={(e) => setAtt(e.target.value)} aria-invalid={!!cerr} aria-describedby={cerr ? "alk-err" : undefined} /></div>
          <div className="field" style={{ margin: 0 }}><label htmlFor="alk-min">Lock for (minutes)</label><input className="input num" id="alk-min" type="number" min={CUSTOM_BOUNDS.minutes[0]} max={CUSTOM_BOUNDS.minutes[1]} value={mins} onChange={(e) => setMins(e.target.value)} aria-invalid={!!cerr} aria-describedby={cerr ? "alk-err" : undefined} /></div>
          <button type="submit" className="btn btn-secondary">Save</button>
        </form>
      ) : null}</WhileClosing>
      <p className="field help errmsg" id="alk-err" role="alert" style={{ display: cerr ? "flex" : "none", marginTop: 6 }}><Icon name="alert" /><span>{cerr}</span></p>
      <ApiTrustedNetworks />
      <JoinDomains />
    </>
  );
}

/** EDGE-20: requests to join only from the company's own email domains; anyone else is invited. Throwaway addresses are always refused. */
function JoinDomains() {
  const L = useLayer();
  const [cur, setCur] = useState<string[] | null>(null); const [text, setText] = useState(""); const [err, setErr] = useState("");
  const load = (sent = "") => svc.getJoinDomains().then((d) => { setCur(d); setText(unlessTyped(sent, d.join("\n"))); }, (e) => setErr(why(e, "Could not load the setting")));
  useEffect(() => { void load(); }, []);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr("");
    const parsed = parseJoinDomains(text); if ("error" in parsed) { setErr(parsed.error); return; }
    try { await svc.setJoinDomains(parsed.domains); await load(text); L.toast(parsed.domains.length ? `Requests to join: ${parsed.domains.join(", ")} only` : "Requests to join: any email domain"); }
    catch (x) { setErr(why(x, "Could not save the domains")); }
  };
  if (!cur) return null;
  return (
    <>
      <div className="sectitle" style={{ marginTop: 20 }}>Requests to join</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>
        {cur.length ? <>Only addresses at <strong>{cur.join(", ")}</strong> (and their subdomains) can ask to join. </> : <>Anyone with your company code can ask to join, from any email domain. </>}
        List your company&apos;s own email domains to accept requests only from them; invite anyone else (auditors, vendors, contractors) by email. A person at another domain is told by email to ask for an invitation, and your admins see nothing. Temporary (disposable) email addresses are always refused. Every change is audited.
      </p>
      <WhileClosing><form onSubmit={save} noValidate style={{ display: "grid", gap: 8, maxWidth: 520 }}>
        <div className="field" style={{ margin: 0 }}>
          <label htmlFor="jd-list">Email domains (one per line, empty for any)</label>
          <textarea className="input" id="jd-list" rows={3} maxLength={1200} placeholder="acme.example" value={text} onChange={(e) => setText(e.target.value)} aria-invalid={!!err} aria-describedby={err ? "jd-err" : undefined} />
        </div>
        <div><button type="submit" className="btn btn-secondary">Save domains</button></div>
      </form></WhileClosing>
      <p className="field help errmsg" id="jd-err" role="alert" style={{ display: err ? "flex" : "none", marginTop: 6 }}><Icon name="alert" /><span>{err}</span></p>
    </>
  );
}
