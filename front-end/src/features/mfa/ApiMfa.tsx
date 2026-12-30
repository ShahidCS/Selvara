import { useCallback, useEffect, useState } from "react";
import { Chip, DataTable, Empty, Icon, Page, StatusChip, type DTColumn, SelectList, Skeleton } from "@/components/ui";
import { LayerFoot } from "@/components/shell/LayerProvider";
import { ServerElevationBanner, useServerElevation, ELEVATE_TEXT } from "@/components/kit/admin/ServerElevation";
import { apiMessage, RequestsTable, utcMin } from "@/components/kit/serverRequests";
import { ROLE_LABEL } from "@/lib/rules";
import { useLayer } from "@/hooks/useLayer";
import { bumpData, useData, useModState } from "@/lib/store";
import { apiFetch } from "@/services/http";
import * as platform from "@/services/platform";
import { CONTACT_CHECKS } from "@/lib/soleAdmin";
import { SoleAdminContact, useConfirmation, type BillingOffer } from "./SoleAdminContact";
import { RECOVERY_ADMIN, RECOVERY_EFFECTS, RECOVERY_HAS_APP } from "@/lib/passwordRecovery";

/* MFA Resets in production (programme group 8a; SOD_MATRIX section 4): a company admin or owner who lost their authenticator. Support (or an
   elevated super admin) asks after three identity checks, with a reason, details and a ticket, naming a second platform super admin; only
   that person decides, never the requester or the person being reset. On approval the server removes the person's authenticators, recovery
   codes and passkeys (kept for a platform super admin) and ends every session; the person, and the log and admins of every company they are privileged in, are told. The other
   members of a company are reset by its own admins, except someone who is a member of more than one company: only platform staff reset them,
   since the authenticator protects every company they work in. Someone who forgot their password before adding an authenticator is restored the
   same way with a password recovery (server/passwordRecovery.ts): on approval a link goes to their own address. */
interface Admin { /** Another active Company Admin can confirm a request. */ sponsor: boolean; tenantId: string; ref: string; company: string; userId: string; person: string; email: string; role: string; mfa: string; pending: boolean }
interface Req { id: string; recovery: boolean; /** When an approved recovery's unused link ends. */ linkUntil?: number; status: string; title: string; requestedBy: string; mine: boolean; named: string; ticket: string; reason: string; person: string; company: string; at: number; expiresAt: number; decided: string | null }
interface Data { admins: Admin[]; supers: { id: string; name: string }[]; checks: string[]; reasons: string[]; recoveryReasons: string[]; requests: Req[] }
const roleName = (role: string) => ROLE_LABEL[role] ?? role;
const CHECK_TEXT: Record<string, string> = {
  "call-back": "Called the person back on the phone number the company already has on record (not one they gave in this request).",
  sponsor: "Another active Company Admin of the same company confirmed the request. A Process Owner does not count.",
  contact: "A contact on record confirmed the request, because the company has no other active Company Admin (details below).",
  id: "Checked a government ID or the company's own identity process, without keeping a copy.",
};
const EFFECTS = ["Their authenticators, recovery codes and passkeys are removed. Someone who is also a platform super admin keeps their passkeys.", "Every session they have ends, in every company.", "They enrol a new authenticator at their next sign-in.", "They are told, and so are the log and the admins of this company and of every other company they are an admin or owner of."];

export function ApiMfa() {
  const v = useData(); const s = useServerElevation(); const L = useLayer();
  const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState("");
  const [view, setView] = useModState<string>("mfa.api.view", "admins");
  useEffect(() => { let on = true; apiFetch<Data>("/admin/mfa").then((x) => { if (on) { setD(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the people")); }); return () => { on = false; }; }, [v]);
  const lock = s.canElevate && s.locked ? ELEVATE_TEXT : undefined; // support asks without an elevation; a super admin elevates first
  const cols: DTColumn<Admin>[] = [
    { key: "person", header: "Person", value: (a) => a.person, locked: true, render: (a) => <span className="strong">{a.person}</span> },
    { key: "email", header: "Email", value: (a) => a.email, render: (a) => a.email },
    { key: "company", header: "Company", value: (a) => a.company, render: (a) => a.company },
    { key: "ref", header: "Code", nowrap: true, value: (a) => a.ref, render: (a) => <span className="num">{a.ref}</span> },
    { key: "role", header: "Role", value: (a) => roleName(a.role), render: (a) => roleName(a.role) },
    { key: "mfa", header: "MFA", value: (a) => (a.pending ? "Reset pending" : a.mfa), render: (a) => (a.pending ? <Chip cls="warn" icon="clock">Reset pending</Chip> : <StatusChip s={a.mfa} />) },
  ];
  const history = d?.requests.filter((r) => r.status !== "Pending") ?? [];
  return (
    <Page mod="mfa" sub="Multi-factor resets for company admins and owners, and for people in more than one company: three identity checks and a named second approver.">
      <ServerElevationBanner s={s} support="You can ask for an MFA reset or a password recovery here. The platform super admin you name decides it." />
      <div className="card" data-tour="mfa-admins">
        <div className="c-head"><div className="seg" role="tablist" aria-label="MFA reset views" data-tour="mfa-views">{[["admins", "People"], ["requests", "Requests"], ["history", "History"]].map((x) => <button key={x[0]} role="tab" aria-selected={view === x[0]} onClick={() => setView(x[0])}>{x[1]}</button>)}</div></div>
        <div className="c-body scroll">
          {err ? <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p> : !d ? <Skeleton />
            : view === "requests" ? <MfaRequests />
            : view === "history" ? (history.length ? <History rows={history} /> : <Empty icon="check" title="No resets yet">Decided, withdrawn and expired requests are listed here.</Empty>)
            : d.admins.length ? (
              <DataTable<Admin> id="mfa-admins-api" label="People platform staff can reset" rows={d.admins} rowKey={(a) => `${a.tenantId}:${a.userId}`} rowLabel={(a) => `${a.person}, ${a.company}`} columns={cols} searchText={(a) => `${a.person} ${a.email} ${a.company} ${a.ref}`}
                rowActions={(a) => [{ label: "Request an MFA reset", whyNot: lock ?? (a.pending ? "A reset is already pending" : !d.supers.some((x) => x.id !== a.userId) ? "No other platform super admin can approve it" : null), run: () => L.openModal("Request an MFA reset", (close) => <><p style={{ margin: "0 0 10px" }}>For <strong>{a.person}</strong>.</p><RequestForm d={d} a={a} close={close} /></>) },
                  { label: "Request a password recovery", whyNot: lock ?? (a.mfa === "Enrolled" ? RECOVERY_HAS_APP : !d.supers.some((x) => x.id !== a.userId) ? "No other platform super admin can approve it" : null), run: () => L.openModal("Request a password recovery", (close) => <RequestForm d={d} a={a} close={close} recovery />) }]}
                filters={[{ key: "mfa", label: "MFA", options: ["Enrolled", "Not enrolled", "Not checked", "Reset pending"], get: (a) => (a.pending ? "Reset pending" : a.mfa) }]} />
            ) : <Empty icon="people" title="Nobody yet">Admins and owners of active companies, and members of more than one company, appear here.</Empty>}
        </div>
      </div>
    </Page>
  );
}

function History({ rows }: { rows: Req[] }) {
  const L = useLayer();
  const end = async (r: Req) => { try { await platform.decideMfaRequest(r.id, "withdraw"); bumpData(); L.toast("Request withdrawn. Its link no longer works."); } catch (x) { L.toast(apiMessage(x, "Could not withdraw the request"), false); } };
  const cols: DTColumn<Req>[] = [
    { key: "at", header: "Requested", value: (r) => r.at, render: (r) => <span className="num">{utcMin(r.at)}</span> },
    { key: "person", header: "Person", value: (r) => r.person, locked: true, render: (r) => <span className="strong">{r.person}</span> },
    { key: "kind", header: "Request", value: (r) => (r.recovery ? "Password recovery" : "MFA reset"), render: (r) => (r.recovery ? "Password recovery" : "MFA reset") },
    { key: "company", header: "Company", value: (r) => r.company, render: (r) => r.company },
    { key: "reason", header: "Reason", value: (r) => r.reason, render: (r) => <span style={{ fontSize: "var(--type-body-sm-size)" }}>{r.reason}</span> },
    { key: "ticket", header: "Ticket", value: (r) => r.ticket, render: (r) => <span className="num">{r.ticket}</span> },
    { key: "by", header: "Asked by", value: (r) => r.requestedBy, render: (r) => r.requestedBy },
    { key: "named", header: "Approver", value: (r) => r.named, render: (r) => r.named },
    { key: "status", header: "Decision", value: (r) => r.status, render: (r) => <><StatusChip s={r.status} />{r.linkUntil ? <span className="field help" style={{ margin: 0 }}>Link unused until <span className="num">{utcMin(r.linkUntil)}</span></span> : null}</> },
    ...(rows.some((r) => r.linkUntil && r.mine) ? [{ key: "act", header: "Actions", render: (r: Req) => (r.linkUntil && r.mine ? <button className="btn btn-ghost sm" aria-label={`Withdraw the password recovery for ${r.person}`} onClick={() => void end(r)}><Icon name="x" />Withdraw</button> : null) }] : []),
  ];
  return <DataTable<Req> id="mfa-history-api" label="MFA reset history" rows={rows} rowKey={(r) => r.id} columns={cols} searchText={(r) => `${r.person} ${r.company} ${r.ticket} ${r.requestedBy}`} />;
}

function RequestForm({ d, a, close, recovery = false }: { d: Data; a: Admin; close: () => void; recovery?: boolean }) {
  const L = useLayer();
  const reasons = recovery ? d.recoveryReasons : d.reasons; const approvers = d.supers.filter((x) => x.id !== a.userId);
  const [checks, setChecks] = useState<string[]>([]); const [reason, setReason] = useState(reasons[0] ?? ""); const [details, setDetails] = useState(""); const [ticket, setTicket] = useState("");
  const [named, setNamed] = useState(approvers[0]?.id ?? ""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const sole = !a.sponsor; const list = sole ? CONTACT_CHECKS : d.checks; const [contact, setContact] = useConfirmation(); const [offer, setOffer] = useState<BillingOffer | null>(null);
  useEffect(() => {
    if (!sole) return; let on = true;
    apiFetch<BillingOffer>(`/admin/mfa/contact/${encodeURIComponent(a.tenantId)}/${encodeURIComponent(a.userId)}`).then((x) => { if (on) setOffer(x); }, (e) => { if (on) setOffer({ billing: null, why: apiMessage(e, "Could not read the billing contact.") }); });
    return () => { on = false; };
  }, [sole, a.tenantId, a.userId]);
  const go = async () => {
    if (busy) return; setErr("");
    if (!list.every((c) => checks.includes(c))) { setErr("Confirm all three identity checks first."); return; }
    setBusy(true);
    try { await apiFetch("/admin/mfa/requests", { method: "POST", body: JSON.stringify({ ...(recovery ? { recovery: true } : {}), userId: a.userId, tenantId: a.tenantId, checks, ...(sole ? { confirmation: contact } : {}), reason, details, ticket: ticket.trim().toUpperCase(), named }) }); bumpData(); close(); L.toast(`${recovery ? "Password recovery" : "Reset"} requested for ${a.person}, waiting for ${approvers.find((x) => x.id === named)?.name ?? "the named approver"}`); }
    catch (x) { setErr(apiMessage(x, "Could not raise the request")); setBusy(false); }
  };
  return (
    <>
      <p style={{ marginTop: 0, lineHeight: "var(--type-body-md-lh)" }}>{recovery ? "For someone who forgot their password before adding an authenticator. This asks to restore the sign-in of " : "This asks to reset multi-factor authentication for "}<b>{a.person}</b> ({a.email}), {roleName(a.role)} of {a.company}. Nothing changes until the named platform super admin approves.</p>
      <div className="sectitle" style={{ marginTop: 0 }}>Effects when approved</div>
      <ul style={{ margin: "0 0 12px", paddingLeft: 18, fontSize: "var(--type-body-sm-size)", lineHeight: "var(--type-body-sm-lh)" }}>{(recovery ? RECOVERY_EFFECTS : EFFECTS).map((x) => <li key={x}>{x}</li>)}</ul>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend className="sectitle">Identity checks (all three required)</legend>
        {list.map((c, i) => (
          <label key={c} className="listrow" style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer", marginBottom: 6 }}>
            <input type="checkbox" data-focus={i === 0 ? true : undefined} style={{ marginTop: 3 }} checked={checks.includes(c)} onChange={(e) => setChecks(e.target.checked ? [...checks, c] : checks.filter((x) => x !== c))} />
            <span style={{ fontSize: "var(--type-body-sm-size)" }}>{CHECK_TEXT[c] ?? c}</span>
          </label>
        ))}
      </fieldset>
      {sole ? <SoleAdminContact v={contact} set={setContact} offer={offer} /> : null}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 8 }}>
        <div className="field"><label htmlFor="mr-reason">Reason</label><SelectList className="select" id="mr-reason" value={reason} onChange={(e) => setReason(e.target.value)}>{reasons.map((x) => <option key={x}>{x}</option>)}</SelectList></div>
        <div className="field"><label htmlFor="mr-ticket">Ticket reference</label><input className="input" id="mr-ticket" maxLength={20} placeholder="SEC-1234" autoComplete="off" spellCheck={false} value={ticket} onChange={(e) => setTicket(e.target.value)} /></div>
      </div>
      <div className="field"><label htmlFor="mr-details">What you verified (at least 10 characters)</label><textarea className="input" id="mr-details" rows={2} maxLength={300} value={details} onChange={(e) => setDetails(e.target.value)} /></div>
      <div className="field"><label htmlFor="mr-named">Named second approver</label>
        <SelectList className="select" id="mr-named" value={named} onChange={(e) => setNamed(e.target.value)} disabled={!approvers.length}>{approvers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</SelectList>
        <span className="help">{approvers.length ? "A platform super admin other than you and the person themselves. The request expires in 24 hours." : "No eligible approver."}</span></div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy || !approvers.length} onClick={go}><Icon name="shieldcheck" />{recovery ? "Request recovery" : "Request reset"}</button></LayerFoot>
    </>
  );
}

function MfaRequests() {
  const load = useCallback(async () => (await platform.listPlatformRequests()).filter((a) => a.kind === "mfa-reset-admin" || a.kind === RECOVERY_ADMIN), []);
  return <RequestsTable id="mfa-requests-api" load={load} decide={platform.decideMfaRequest}
    note="Only the named platform super admin decides a request, in an elevated session; the requester may withdraw it. A request expires after 24 hours." />;
}
