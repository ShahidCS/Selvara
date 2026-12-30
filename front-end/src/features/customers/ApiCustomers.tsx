import { useEffect, useState } from "react";
import { DataTable, Empty, Page, StatusChip, type DTColumn, RowActions, Icon, Chip, Skeleton } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { ELEVATE_TEXT, elevationLock, ServerElevationBanner, useServerElevation, type ElevationState } from "@/components/kit/admin/ServerElevation";
import { apiMessage, LegalHoldNote, notSentText, RequestsTable, utcMin } from "@/components/kit/serverRequests";
import { ResetFacts } from "@/components/kit/ResetFacts";
import { closeHoldWhy } from "@/lib/retention";
import { REASON_MIN, reasonBlock } from "@/lib/rules";
import { isEmail } from "@/lib/security";
import { labelOf, settingDef } from "@/lib/governance";
import { bumpData, useData, useModState } from "@/lib/store";
import { tabNamed, useNameRecord } from "@/lib/recordName";
import { useRouteAgain } from "@/lib/route";
import { unlessTyped } from "@/lib/unlessTyped";
import * as svc from "@/services/platform";
import { ApiSupportSessions } from "./ApiSupportSessions";
import { SupportQuestions } from "./SupportQuestions";
import { GovernanceForm } from "./GovernanceForm";

/* Customers & Usage in production (slice 3a): the companies on the platform, with member counts only (no member names). An elevated platform
   super admin asks to create, suspend or reactivate a company; another super admin approves under Requests, and only then does it happen. A
   new company's first admin joins with a link the platform creates once the company exists. Support access (slice 3b): read-only sessions in a
   company that gave a support grant. Billing, plans and usage are later slices. */
const ASSISTED = "assisted"; // super admins only, as the server's list
const VIEWS: [string, string][] = [["companies", "Companies"], ["requests", "Requests"], [ASSISTED, "Assisted requests"], ["closures", "Closures"], ["support", "Support access"], ["questions", "Support questions"]];
/** GAP-078: why Invite first admin is unavailable while the company has an open admin invitation. */
const ADMIN_INVITE_OPEN = "An admin invitation is open: send it with Email first admin. A new first admin can be invited once it runs out, 72 hours after it was created.";

export function ApiCustomers({ param }: { param?: string | null }) {
  const s = useServerElevation();
  const [v, setV] = useModState<string>("customers.api.view", "companies");
  // a link to one tab: /admin/customers/requests (notices and emails), or the support inbox email's older ?view=questions
  const again = useRouteAgain();
  useEffect(() => { const q = param || new URLSearchParams(window.location.search).get("view"); if (q && VIEWS.some((x) => x[0] === q)) setV(q); }, [param, setV, again]);
  const views = VIEWS.filter((x) => x[0] !== ASSISTED || s.canElevate); const view = views.some((x) => x[0] === v) ? v : "companies";
  useNameRecord(...tabNamed(VIEWS, param, view));
  const wait = v === ASSISTED && !s.loaded; // its tab shows once the page knows who is asking
  return (
    <Page mod="customers" sub="Companies on the platform. Changes need an elevated session and a second platform super admin's approval.">
      <ServerElevationBanner s={s} support="Support accounts answer support questions and open support sessions here. An elevated platform super admin makes every other change." />
      <div className="card">
        <div className="c-head"><div className="seg" role="tablist" data-tour="customers-views">{views.map((x) => <button key={x[0]} role="tab" aria-selected={!wait && view === x[0]} onClick={() => setV(x[0])}>{x[1]}</button>)}</div></div>
        <div className="c-body scroll">
          {wait ? <Skeleton /> : view === "companies" ? <Companies s={s} openClosures={() => setV("closures")} /> : view === ASSISTED ? <Assisted s={s} /> : view === "closures" ? <Closures s={s} /> : view === "support" ? <ApiSupportSessions s={s} /> : view === "questions" ? <SupportQuestions /> : (
            <RequestsTable id="platform-requests-api" load={svc.listPlatformRequests} decide={svc.decidePlatformRequest} withdrawLock={(a) => (svc.WITHDRAW[a.kind] ? undefined : elevationLock(s))}
              note="Creating, suspending, reactivating or closing a company, cancelling a closure, inviting a new first admin, erasing an account, switching on retention deletion and recording an audit chain repair need a second platform super admin, each in an elevated session. Nobody approves their own request. You may withdraw your own; an MFA reset, a password recovery or a log export needs no elevation for that. A request expires after 24 hours." />
          )}
        </div>
      </div>
    </Page>
  );
}

/* ---------- platform-assisted approval (decision 4, migration 0034; SOD_MATRIX section 23) ---------- */
const DASH = <span style={{ color: "var(--muted)" }}>—</span>;
const KIND_LABEL: Record<svc.AssistedRequest["kind"], string> = { "team-invite": "Invitation", "team-role": "Role grant", "team-owner": "Company Owner transfer", "team-setting": "Single sign-on setting", "mfa-reset-member": "MFA reset", "password-recovery-member": "Password recovery" };
/** A company with no second admin cannot decide its own invitation or grant of a privileged role, a transfer of its Company Owner role, or
 *  a change of "Single sign-on required" (migration 0043), nor a member's MFA reset or password recovery that nobody else there could approve (0052):
 *  an elevated super admin decides it here, with a reason, after checking with the company outside Selvara. The request only, never the
 *  company's workspace. */
function Assisted({ s }: { s: ElevationState }) {
  const v = useData(); const L = useLayer();
  const [rows, setRows] = useState<svc.AssistedRequest[] | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.listAssisted().then((x) => { if (on) { setRows(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the assisted requests")); }); return () => { on = false; }; }, [v]);
  const setting = (a: svc.AssistedRequest, v: string) => { const def = a.detail.key ? settingDef(a.detail.key) : undefined; return def ? labelOf(def, v) : v; };
  const person = (a: svc.AssistedRequest) => [a.detail.email, a.detail.name, a.detail.toName ? `to ${a.detail.toName}` : ""].filter(Boolean).join(" · ");
  const change = (a: svc.AssistedRequest) => a.detail.role ?? (a.detail.to && a.detail.from ? `${setting(a, a.detail.from)} → ${setting(a, a.detail.to)}` : "");
  const cols: DTColumn<svc.AssistedRequest>[] = [
    { key: "company", header: "Company", value: (a) => a.company, locked: true, render: (a) => <span className="strong">{a.company}</span> },
    { key: "ref", header: "Code", nowrap: true, value: (a) => a.ref, render: (a) => <span className="num">{a.ref}</span> },
    { key: "kind", header: "Kind", value: (a) => KIND_LABEL[a.kind], render: (a) => KIND_LABEL[a.kind] },
    { key: "title", header: "Request", value: (a) => a.title, render: (a) => a.title },
    { key: "person", header: "Person", value: (a) => person(a), emptyWhen: (a) => !person(a), render: (a) => person(a) || DASH },
    { key: "change", header: "Role or setting", value: (a) => change(a), emptyWhen: (a) => !change(a), render: (a) => change(a) || DASH },
    { key: "by", header: "Requested by", value: (a) => a.requester, render: (a) => a.requester },
    { key: "when", header: "Expires", nowrap: true, value: (a) => a.expiresAt, render: (a) => <span className="num">{utcMin(a.expiresAt)}</span> },
    { key: "act", header: "Actions", render: (a) => (a.block || s.locked ? <span className="field help" style={{ margin: 0 }}>{a.block ?? elevationLock(s)}</span> : (
      <RowActions of={a.title} actions={[
        { label: "Approve", icon: "check", name: `Approve: ${a.title}`, run: () => L.openModal("Approve assisted request", (close) => <DecideAssisted a={a} approve close={close} />) },
        { label: "Reject", icon: "x", name: `Reject: ${a.title}`, run: () => L.openModal("Reject assisted request", (close) => <DecideAssisted a={a} approve={false} close={close} />) },
      ]} />)) },
  ];
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!rows) return <p style={{ color: "var(--muted)" }}>Loading assisted requests…</p>;
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>People decisions of companies with no second admin who could decide them: a privileged invitation or grant, a Company Owner transfer, or the MFA reset or password recovery of a member whom nobody else there could approve. Confirm with the company through a channel outside Selvara before you decide. Both logs record the decision, and the requester is told. Once the company has somebody who could decide, it decides its own requests.</p>
      {rows.length ? <DataTable<svc.AssistedRequest> id="assisted-requests-api" label="Assisted requests" rows={rows} rowKey={(a) => a.id} columns={cols} searchText={(a) => `${a.company} ${a.ref} ${a.title} ${a.requester}`} />
        : <Empty compact icon="check" title="No assisted requests">Requests from companies with a single admin appear here.</Empty>}
    </>
  );
}
function DecideAssisted({ a, approve, close }: { a: svc.AssistedRequest; approve: boolean; close: () => void }) {
  const L = useLayer();
  const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; const short = reasonBlock(reason); if (short) { setErr(short); return; }
    setBusy(true);
    try { const x = await svc.decideAssisted(a.id, approve ? "approve" : "reject", reason.trim()); close(); bumpData(); L.toast(!approve ? "Request rejected" : x.warning ? `Approved. ${x.warning}` : "Approved and applied in the company"); }
    catch (e) { setErr(apiMessage(e, "Could not record the decision")); setBusy(false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 6px" }}><strong>{a.title}</strong></p>
      <p className="field help" style={{ marginTop: 0 }}>{a.company} ({a.ref}), requested by {a.requester} on {utcMin(a.createdAt)}.</p>
      {a.review ? <div style={{ margin: "0 0 12px" }}><ResetFacts r={a.review} /></div> : null}
      <div className="field"><label htmlFor="as-reason">Reason, with how you confirmed it with the company (at least {REASON_MIN} characters)</label>
        <textarea className="input" id="as-reason" data-focus rows={3} maxLength={300} style={{ resize: "vertical" }} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "as-err" : undefined} /></div>
      <p className="field help errmsg" id="as-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className={`btn ${approve ? "btn-primary" : "btn-danger"}`} disabled={busy} onClick={go}>{approve ? "Approve" : "Reject"}</button>
      </div>
    </>
  );
}

function Companies({ s, openClosures }: { s: ElevationState; openClosures: () => void }) {
  const v = useData(); const L = useLayer();
  const [rows, setRows] = useState<svc.PlatformCompany[] | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.listCompanies().then((x) => { if (on) { setRows(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the companies")); }); return () => { on = false; }; }, [v]);
  const gate = elevationLock(s) ?? null;
  const link = async (c: svc.PlatformCompany) => {
    try { const r = await svc.adminLink(c.ref); bumpData(); if (r.emailed) L.toast(`The invitation was emailed to ${r.email}`); else L.toast(notSentText(r.email, r.mail), false); }
    catch (x) { L.toast(apiMessage(x, "Could not create the link"), false); }
  };
  const cols: DTColumn<svc.PlatformCompany>[] = [
    { key: "name", header: "Company", value: (c) => c.name, locked: true, render: (c) => <span className="strong">{c.name}</span> },
    { key: "ref", header: "Code", value: (c) => c.ref, render: (c) => <span className="num">{c.ref}</span> },
    { key: "status", header: "Status", value: (c) => c.status, render: (c) => <><StatusChip s={c.status} />{c.closing ? <span className="field help" style={{ margin: 0 }}>Closing: export window open</span> : null}</> },
    { key: "members", header: "Members", value: (c) => c.members, render: (c) => <span className="num">{c.members}</span> },
    { key: "admins", header: "Admins", value: (c) => c.admins, render: (c) => <span className="num">{c.admins}</span> },
    { key: "invAdmin", header: "Open admin invitations", value: (c) => c.pendingAdminInvites, render: (c) => <span className="num">{c.pendingAdminInvites}</span> },
    { key: "inv", header: "All open invitations", value: (c) => c.pendingInvites, render: (c) => <span className="num">{c.pendingInvites}</span> },
    { key: "act", header: "Actions", render: (c) => (
      <RowActions of={c.name} tour="customers-row-actions" actions={[
        c.admins === 0 && c.pendingAdminInvites > 0 && { label: "Email first admin", icon: "user", name: `Email the first admin invitation: ${c.name}`, whyNot: gate, run: () => link(c) },
        // GAP-078 (owner decision 2026-12-06): only an open admin invitation stops it; the server also refuses an open invitation for the address
        c.admins === 0 && c.status === "Active" && { label: "Invite first admin", icon: "user", name: `Invite a new first admin: ${c.name}`, whyNot: c.pendingAdminInvites > 0 ? ADMIN_INVITE_OPEN : gate, run: () => L.openModal(`Invite a new first admin to ${c.name}`, (close) => <ReinviteForm c={c} close={close} />) },
        c.status === "Active" && { label: "Suspend", icon: "x", name: `Suspend: ${c.name}`, whyNot: gate, run: () => L.openModal(`Suspend ${c.name}`, (close) => <StatusForm c={c} action="suspend" close={close} />) },
        c.status === "Suspended" && !c.closing && { label: "Reactivate", icon: "check", name: `Reactivate: ${c.name}`, whyNot: gate, run: () => L.openModal(`Reactivate ${c.name}`, (close) => <StatusForm c={c} action="reactivate" close={close} />) },
        c.status !== "Closed" && { label: "Plan tier and setting locks", icon: "lock", name: `Plan tier and setting locks: ${c.name}`, whyNot: gate, run: () => L.openModal(`Plan tier and setting locks of ${c.name}`, (close) => <GovernanceForm c={c} close={close} />, undefined, { wide: true }) },
        c.closing && { label: "Open Closures", icon: "chevron", name: `Open Closures: ${c.name}`, run: openClosures }, // reactivated or closed only through its closure
        c.status !== "Closed" && !c.closing && { label: "Close company", icon: "trash", name: `Close: ${c.name}`, whyNot: gate, run: () => L.openModal(`Close ${c.name}`, (close) => <CloseForm c={c} close={close} />) },
      ]} />) },
  ];
  return (
    <>
      {s.canElevate ? <CreateForm locked={s.locked} /> : null}
      {err ? <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p> : null}
      {rows ? <DataTable<svc.PlatformCompany> id="platform-companies-api" label="Companies" rows={rows} rowKey={(c) => c.id} rowLabel={(c) => c.name} columns={cols} searchText={(c) => `${c.name} ${c.ref} ${c.status}`}
        filters={[{ key: "status", label: "Status", options: ["Active", "Suspended", "Closed"], get: (c) => c.status }]} />
        : err ? null : <p style={{ color: "var(--muted)" }}>Loading companies…</p>}
    </>
  );
}

function CreateForm({ locked }: { locked: boolean }) {
  const L = useLayer();
  const [ref, setRef] = useState(""); const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const send = async (e: React.FormEvent) => {
    e.preventDefault(); if (busy || locked) return; setBusy(true); setErr("");
    try { await svc.requestCompany(ref.trim().toLowerCase(), name, email); setRef(unlessTyped(ref, "")); setName(unlessTyped(name, "")); setEmail(unlessTyped(email, "")); bumpData(); L.toast("Request sent: another platform super admin approves it under Requests"); }
    catch (x) { setErr(apiMessage(x, "Could not send the request")); }
    setBusy(false);
  };
  return (
    <form onSubmit={send} noValidate aria-labelledby="cc-h" data-tour="customers-create" className="form-stack">
      <div className="sectitle" id="cc-h">Create a company</div>
      <div className="form-row">
        <div className="field"><label htmlFor="cc-name">Company name</label><input className="input" id="cc-name" maxLength={120} value={name} onChange={(e) => { setName(e.target.value); setErr(""); }} aria-describedby="cc-help cc-err" /></div>
        <div className="field"><label htmlFor="cc-ref">Company code</label><input className="input num" id="cc-ref" maxLength={40} autoCapitalize="none" spellCheck={false} placeholder="acme-eu" value={ref} onChange={(e) => { setRef(e.target.value); setErr(""); }} aria-describedby="cc-help cc-err" /></div>
        <div className="field"><label htmlFor="cc-email">First admin&apos;s work email</label><input className="input" id="cc-email" type="email" maxLength={254} autoComplete="off" value={email} onChange={(e) => { setEmail(e.target.value); setErr(""); }} aria-describedby="cc-help cc-err" /></div>
      </div>
      <p className="field help" id="cc-help">The code is what people type to join (3 to 40 lower-case letters, digits and hyphens). Another platform super admin approves; then use Email first admin to send them an invitation by email. Platform staff cannot be a company admin.</p>
      <p className="field help errmsg" id="cc-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="form-acts"><button type="submit" className="btn btn-primary" disabled={busy || locked} title={locked ? ELEVATE_TEXT : undefined}>Request</button></div>
    </form>
  );
}

/** GAP-077: the closures, with the export window's countdown, and Cancel (a request a second super admin approves) while it is open. */
function Closures({ s }: { s: ElevationState }) {
  const v = useData(); const L = useLayer();
  const [rows, setRows] = useState<svc.CompanyClosure[] | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.listClosures().then((x) => { if (on) { setRows(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the closures")); }); return () => { on = false; }; }, [v]);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const left = (c: svc.CompanyClosure) => (c.status !== "Window" ? "—" : c.due && c.holds?.length ? "Ended: not deleted while a legal hold is active" : c.due ? "Ended: deleted at the next daily run" : `${Math.ceil(c.msLeft / 86_400_000)} day${Math.ceil(c.msLeft / 86_400_000) === 1 ? "" : "s"} left (until ${day(c.exportUntil)})`);
  const chip = (c: svc.CompanyClosure) => c.status === "Window" ? <StatusChip s="Suspended" /> : c.status === "Cancelled" ? <StatusChip s="Active" /> : <StatusChip s="Closed" />;
  const cols: DTColumn<svc.CompanyClosure>[] = [
    { key: "name", header: "Company", value: (c) => c.name, locked: true, render: (c) => <span className="strong">{c.name}</span> },
    { key: "ref", header: "Code", nowrap: true, value: (c) => c.ref, render: (c) => <span className="num">{c.ref}</span> },
    { key: "status", header: "Closure", value: (c) => c.status, render: (c) => <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>{chip(c)}<span>{c.status === "Window" ? "Export window" : c.status}</span></span> },
    { key: "holds", header: "Legal holds", value: (c) => (c.holds ?? []).join(", "), emptyWhen: (c) => !c.holds?.length, render: (c) => (c.holds?.length ? <Chip cls="warn" icon="alert">{c.holds.join(", ")}</Chip> : DASH) },
    { key: "left", header: "Export window", value: (c) => (c.status === "Window" ? c.msLeft : -1), render: (c) => <span>{left(c)}</span> },
    { key: "by", header: "Requested by", value: (c) => c.requestedBy, render: (c) => c.requestedBy },
    { key: "approvedBy", header: "Approved by", value: (c) => c.approvedBy, render: (c) => c.approvedBy },
    { key: "approvedOn", header: "Approved on", nowrap: true, defaultHidden: true, value: (c) => c.approvedAt, render: (c) => <span className="num">{day(c.approvedAt)}</span> },
    { key: "reason", header: "Reason", value: (c) => c.reason, render: (c) => c.reason },
    { key: "ticket", header: "Ticket", nowrap: true, defaultHidden: true, value: (c) => c.ticket, render: (c) => (c.ticket ? <span className="num">{c.ticket}</span> : DASH) },
    { key: "act", header: "Actions", render: (c) => (
      <RowActions of={c.name} actions={[
        c.status === "Window" && (!c.due || !!c.holds?.length) && { label: "Cancel closure", icon: "refresh", name: `Cancel the closure: ${c.name}`, whyNot: elevationLock(s) ?? null, run: () => L.openModal(`Cancel the closure of ${c.name}`, (close) => <CancelCloseForm c={c} close={close} />) },
      ]} />) },
  ];
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>A closed company is suspended at once; for 30 days its admins and owners can still sign in to read and export its data. Then the daily purge job deletes its workspace, files, settings, memberships and audit log. Billing records are kept, as the law requires. A legal hold stops the deletion until the company&apos;s admins release it; once the export window has ended, cancel the closure to give them access. A company that was suspended before its closure must then also be reactivated.</p>
      {err ? <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p> : null}
      {rows ? <DataTable<svc.CompanyClosure> id="platform-closures-api" label="Closures" rows={rows} rowKey={(c) => `${c.tenantId}-${c.approvedAt}`} rowLabel={(c) => c.name} columns={cols} searchText={(c) => `${c.name} ${c.ref} ${c.status}`} />
        : err ? null : <p style={{ color: "var(--muted)" }}>Loading closures…</p>}
    </>
  );
}
/** A reason and a ticket for a closure request or its cancellation. */
function ReasonTicket({ intro, button, danger, blocked, send, close }: { intro: string; button: string; danger?: boolean; /** Why it cannot be sent now. */ blocked?: string; send: (reason: string, ticket: string) => Promise<unknown>; close: () => void }) {
  const L = useLayer();
  const [reason, setReason] = useState(""); const [ticket, setTicket] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (reason.trim().length < 15) { setErr("Give a reason of at least 15 characters."); return; }
    if (!/^[A-Z]{2,6}-\d{1,6}$/.test(ticket.trim().toUpperCase())) { setErr("Enter a ticket reference such as OPS-1234."); return; }
    setBusy(true);
    try { await send(reason.trim(), ticket.trim().toUpperCase()); close(); bumpData(); L.toast("Request sent: another platform super admin approves it under Requests"); }
    catch (e) { setErr(apiMessage(e, "Could not send the request")); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>{intro}</p>
      <div className="field"><label htmlFor="ct-reason">Reason (at least 15 characters)</label><textarea className="input" id="ct-reason" data-focus rows={3} maxLength={300} style={{ resize: "vertical" }} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "ct-err" : undefined} /></div>
      <div className="field"><label htmlFor="ct-ticket">Ticket</label><input className="input num" id="ct-ticket" maxLength={12} placeholder="OPS-1234" value={ticket} onChange={(e) => { setTicket(e.target.value); setErr(""); }} aria-describedby={err ? "ct-err" : undefined} /></div>
      <p className="field help errmsg" id="ct-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className={`btn ${danger ? "btn-danger" : "btn-primary"}`} disabled={busy || !!blocked} title={blocked} onClick={go}>{button}</button>
      </div>
    </>
  );
}
function CloseForm({ c, close }: { c: svc.PlatformCompany; close: () => void }) {
  return <>{c.holds?.length ? <LegalHoldNote holds={c.holds} suspended={c.status === "Suspended"} /> : null}<ReasonTicket close={close} danger blocked={c.holds?.length ? closeHoldWhy(c.status === "Suspended") : undefined} button="Request closure" send={(r, t) => svc.requestClose(c.ref, r, t)}
    intro={`When another platform super admin approves, ${c.name} is suspended at once: its people lose access. For 30 days its admins and owners can still sign in to read and export its data; the closure can be cancelled in that time. After that its workspace, files, settings, memberships and audit log are deleted. Billing records are kept.`} /></>;
}
function CancelCloseForm({ c, close }: { c: svc.CompanyClosure; close: () => void }) {
  return <ReasonTicket close={close} button="Request cancellation" send={(r, t) => svc.requestCancelClose(c.tenantId, r, t)}
    intro={`When another platform super admin approves, ${c.name} gets its access back (status ${c.status === "Window" ? "as before the closure" : c.status}) and nothing is deleted.`} />;
}

/** GAP-078: a company with no active admin and no open admin invitation (its first admin's invitation ran out, or its admins left) gets a new
 *  first admin by invitation, through a request another elevated platform super admin approves. An open invitation of another role does not
 *  stop it, unless it is for the same address (owner decision 2026-12-06; the server decides). Recorded in the platform's log and the company's. */
function ReinviteForm({ c, close }: { c: svc.PlatformCompany; close: () => void }) {
  const L = useLayer();
  const [email, setEmail] = useState(""); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    const e = email.trim().toLowerCase();
    if (!isEmail(e)) { setErr("Enter the new first admin's work email."); document.getElementById("ri-email")?.focus(); return; }
    const short = reasonBlock(reason); if (short) { setErr(short); document.getElementById("ri-reason")?.focus(); return; }
    setBusy(true);
    try { await svc.requestAdminInvite(c.ref, e, reason.trim()); close(); bumpData(); L.toast("Request sent: another platform super admin approves it under Requests"); }
    catch (x) { setErr(apiMessage(x, "Could not send the request")); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>{c.name} has no active admin and no open admin invitation. When another platform super admin approves, an admin invitation for this address is created (it works for 72 hours); then use Email first admin to send it. Use an address that has no open invitation to {c.name} for another role. The company&apos;s own audit log records it.</p>
      <div className="field"><label htmlFor="ri-email">New first admin&apos;s work email</label><input className="input" id="ri-email" data-focus type="email" maxLength={254} autoComplete="off" value={email} onChange={(e) => { setEmail(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "ri-err" : undefined} /></div>
      <div className="field"><label htmlFor="ri-reason">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="ri-reason" rows={3} maxLength={300} style={{ resize: "vertical" }} placeholder="e.g. The first admin's invitation ran out; the customer named a new admin in ticket OPS-1234" value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "ri-err" : undefined} /></div>
      <p className="field help errmsg" id="ri-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={go}>Request invitation</button>
      </div>
    </>
  );
}

function StatusForm({ c, action, close }: { c: svc.PlatformCompany; action: "suspend" | "reactivate"; close: () => void }) {
  const L = useLayer();
  const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (reason.trim().length < REASON_MIN) { setErr(`Give a reason of at least ${REASON_MIN} characters.`); return; }
    setBusy(true);
    try { await svc.requestStatus(c.ref, action, reason); close(); bumpData(); L.toast("Request sent: another platform super admin approves it under Requests"); }
    catch (e) { setErr(apiMessage(e, "Could not send the request")); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>{action === "suspend" ? `When approved, nobody in ${c.name} can sign in or use the workspace until it is reactivated. Their data is kept.` : `When approved, members of ${c.name} can sign in again.`} The company&apos;s own audit log records it.</p>
      <div className="field"><label htmlFor="sf-reason">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="sf-reason" data-focus rows={3} maxLength={300} style={{ resize: "vertical" }} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "sf-err" : undefined} /></div>
      <p className="field help errmsg" id="sf-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className={`btn ${action === "suspend" ? "btn-danger" : "btn-primary"}`} disabled={busy} onClick={go}>Request {action === "suspend" ? "suspension" : "reactivation"}</button>
      </div>
    </>
  );
}
