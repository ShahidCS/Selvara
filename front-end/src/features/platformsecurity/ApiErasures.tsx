import { useEffect, useState } from "react";
import { Chip, Icon, Table, Empty, Skeleton } from "@/components/ui";
import { elevationLock, type ElevationState } from "@/components/kit/admin/ServerElevation";
import { askReason } from "@/components/kit/ReasonDialog";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { REQUESTED_TEXT, RequestsLink } from "@/components/kit/admin/PlatformRequests";
import { LayerFoot } from "@/components/shell/LayerProvider";
import { useLayer } from "@/hooks/useLayer";
import { bumpData, useData } from "@/lib/store";
import { apiFetch } from "@/services/http";

/* Account erasure (EDGE-19, server erasure.ts). Platform super admins only, each elevated: one asks (reason, ticket), a second approves in
   Customers & Usage, Requests; the account is blocked at once, and a super admin erases it once 14 days have passed, unless cancelled. The person must have left every company
   first (their company offboards them). Platform staff see the list; only an elevated super admin acts. An erasure being completed
   (Completing) can no longer be cancelled; if its completion stopped part way, completing it again finishes it. */
interface Erasure { userId: string; person: string; pseudonym: string; email: string; status: "Scheduled" | "Completing" | "Cancelled" | "Completed"; ticket: string; requestedBy: string; approvedBy: string;
  scheduledAt: number; dueAt: number; due: boolean; completing?: { at: number; by: string }; completedAt?: number; cancelledAt?: number; result?: { auditEntries: number; records: number; companies: number } }
const MIN = 15;

export function ApiErasures({ s }: { s: ElevationState }) {
  const v = useData(); const L = useLayer();
  const [rows, setRows] = useState<Erasure[] | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; apiFetch<Erasure[]>("/admin/erasures").then((x) => { if (on) { setRows(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the erasures")); }); return () => { on = false; }; }, [v]);
  const lock = elevationLock(s);
  /** Erasure cannot be undone: it is confirmed first, naming the person and what is removed. Cancel has the first focus. */
  const confirmErase = (x: Erasure) => askReason(L, { title: `Erase ${x.person}'s account?`, label: "", danger: true, focusCancel: true, confirm: "Erase account", intro: <EraseSummary x={x} />,
    run: async () => { await apiFetch(`/admin/erasures/${encodeURIComponent(x.userId)}/complete`, { method: "POST", body: "{}" }); return `${x.pseudonym}: erased`; } });
  /** A completion that stopped part way (Completing) is finished by completing it again: the server erases what is left and records it. */
  const confirmFinish = (x: Erasure) => askReason(L, { title: `Finish erasing ${x.person}'s account?`, label: "", danger: true, focusCancel: true, confirm: "Finish erasure",
    intro: <><p style={{ margin: "0 0 8px" }}>{x.completing ? `${x.completing.by} started this erasure on ${utcMin(x.completing.at)}` : "This erasure was started"} and it did not finish. It can no longer be cancelled.</p><EraseSummary x={x} /></>,
    run: async () => { await apiFetch(`/admin/erasures/${encodeURIComponent(x.userId)}/complete`, { method: "POST", body: "{}" }); return `${x.pseudonym}: erased`; } });
  return (
    <section className="card" aria-labelledby="era-h" data-tour="security-erasures">
      <div className="c-head"><h2 id="era-h">Account erasure</h2>
        <div className="r">{s.canElevate ? <button className="btn btn-secondary sm" disabled={!!lock} title={lock} onClick={() => L.openModal("Ask to erase an account", (close) => <Ask close={close} />)}><Icon name="plus" />Ask to erase</button> : null}</div></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p className="field help" style={{ margin: 0 }}>Erasure on request (GDPR Art. 17). A second super admin approves in <RequestsLink />; the account is then blocked at once. After 14 days a super admin completes the erasure here, unless it is cancelled: Selvara never does it by itself, and reminds every super admin on that day and weekly until it is done. Erasing removes the sign-in account&apos;s data, credentials and sessions, replaces the person&apos;s name with a pseudonym in audit entries and workspace records, and removes their email and client addresses. Audit entries written before migration 0014 are kept, restricted, until their retention ends.</p>
        {err ? <p className="errmsg errmsg-inherit" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{err}</span></p> : !rows ? <Skeleton /> : !rows.length ? <Empty compact icon="shieldcheck" title="No erasures" /> : (
          <div style={{ margin: "0 -16px" }}>
            <Table cols={[{ t: "Person" }, { t: "Email" }, { t: "Status" }, { t: "Erased after" }, { t: "Ticket" }, { t: "" }]}>
              {rows.map((x) => (
                <tr key={x.userId + x.scheduledAt}>
                  <td className="strong">{x.person}</td>
                  <td>{x.email}</td>
                  <td>{x.status === "Completed" ? <Chip cls="ok" icon="check">Erased</Chip> : x.status === "Cancelled" ? <Chip cls="" icon="x">Cancelled</Chip> : x.status === "Completing" ? <Chip cls="warn" icon="refresh" title="Being erased: it can no longer be cancelled">Completing</Chip> : x.due ? <Chip cls="warn" icon="alert">Due</Chip> : <Chip cls="warn" icon="clock">Blocked, waiting</Chip>}</td>
                  <td className="num" style={{ fontSize: "var(--type-caption-size)" }}>{x.status === "Completed" && x.completedAt ? `done ${utcMin(x.completedAt)}` : x.status === "Completing" && x.completing ? `started ${utcMin(x.completing.at)}` : utcMin(x.dueAt)}</td>
                  <td className="num">{x.ticket}</td>
                  <td className="r">{s.canElevate && x.status === "Scheduled" ? (
                    <div className="btngrp" style={{ justifyContent: "flex-end" }}>
                      <button className="btn btn-ghost sm" disabled={!!lock} title={lock} aria-label={`Cancel erasure: ${x.person}`} onClick={() => L.openModal("Cancel the erasure", (close) => <><p style={{ margin: "0 0 10px" }}>The erasure of <strong>{x.person}</strong>&apos;s account.</p><Cancel x={x} close={close} /></>)}><Icon name="x" />Cancel</button>
                      {x.due ? <button className="btn btn-danger sm" disabled={!!lock} title={lock} aria-label={`Erase now: ${x.person}`} onClick={() => confirmErase(x)}><Icon name="trash" />Erase now</button> : null}
                    </div>
                  ) : s.canElevate && x.status === "Completing" ? (
                    <div className="btngrp" style={{ justifyContent: "flex-end" }}>
                      <button className="btn btn-danger sm" disabled={!!lock} title={lock} aria-label={`Finish erasure: ${x.person}`} onClick={() => confirmFinish(x)}><Icon name="refresh" />Finish erasure</button>
                    </div>
                  ) : null}</td>
                </tr>
              ))}
            </Table>
          </div>
        )}
        {!s.canElevate && s.loaded ? <p className="field help" style={{ margin: 0 }}>Read-only for your role: only a platform super admin can ask for, cancel or complete an erasure.</p> : null}
      </div>
    </section>
  );
}

function Ask({ close }: { close: () => void }) {
  const L = useLayer(); const [email, setEmail] = useState(""); const [reason, setReason] = useState(""); const [ticket, setTicket] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; if (reason.trim().length < MIN) { setErr(`Give a reason of at least ${MIN} characters.`); return; }
    setBusy(true);
    try { await apiFetch("/admin/erasures", { method: "POST", body: JSON.stringify({ email, reason, ticket }) }); bumpData(); close(); L.toast(REQUESTED_TEXT); }
    catch (x) { setErr(apiMessage(x, "Could not ask for the erasure")); setBusy(false); }
  };
  return (
    <>
      <div className="field"><label htmlFor="era-email">The person&apos;s email address</label><input className="input" id="era-email" data-focus type="email" maxLength={254} autoComplete="off" value={email} onChange={(e) => { setEmail(e.target.value); setErr(""); }} /></div>
      <div className="field"><label htmlFor="era-reason">Reason (at least {MIN} characters)</label><textarea className="input" id="era-reason" rows={3} maxLength={300} style={{ resize: "vertical" }} placeholder="Who asked, how you verified them" value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div>
      <div className="field"><label htmlFor="era-ticket">Ticket</label><input className="input num" id="era-ticket" maxLength={12} placeholder="PRIV-123" value={ticket} onChange={(e) => { setTicket(e.target.value); setErr(""); }} /></div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <p className="field help">The person must have left every company first. Once a second super admin approves, the account is blocked at once. After 14 days a super admin completes the erasure; you all get a reminder.</p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={go}>Ask to erase</button></LayerFoot>
    </>
  );
}

function Cancel({ x, close }: { x: Erasure; close: () => void }) {
  const L = useLayer(); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; if (reason.trim().length < MIN) { setErr(`Give a reason of at least ${MIN} characters.`); return; }
    setBusy(true);
    try { await apiFetch(`/admin/erasures/${encodeURIComponent(x.userId)}/cancel`, { method: "POST", body: JSON.stringify({ reason }) }); bumpData(); close(); L.toast("Erasure cancelled; the account is unblocked"); }
    catch (e) { setErr(apiMessage(e, "Could not cancel the erasure")); setBusy(false); }
  };
  return (
    <>
      <div className="field"><label htmlFor="era-cancel">Reason (at least {MIN} characters)</label><textarea className="input" id="era-cancel" data-focus rows={3} maxLength={300} style={{ resize: "vertical" }} placeholder="For example: the person withdrew the request" value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "era-cerr" : undefined} /></div>
      <p className="field help errmsg" id="era-cerr" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <p className="field help">The account is unblocked at once. Recorded in the platform audit log.</p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Keep scheduled</button><button className="btn btn-primary" disabled={busy} onClick={go}>Cancel the erasure</button></LayerFoot>
    </>
  );
}

/** What "Erase account" removes (server erasure.ts and migration 0015), said before it happens. */
function EraseSummary({ x }: { x: Erasure }) {
  return (
    <>
      <p style={{ margin: "0 0 8px" }}>This erases <strong>{x.person}</strong> ({x.email}) for good. It cannot be undone.</p>
      <ul style={{ margin: "0 0 8px", paddingLeft: 18, lineHeight: "var(--type-body-md-lh)" }}>
        <li>Their sign-in account, credentials and sessions are removed. The account stays blocked.</li>
        <li>Their name is replaced with the pseudonym <strong>{x.pseudonym}</strong> in audit entries and workspace records.</li>
        <li>Their email and client addresses are removed.</li>
      </ul>
      <p className="field help" style={{ margin: 0 }}>Ticket <span className="num">{x.ticket}</span>. Recorded in the platform audit log; each company&apos;s log shows only the pseudonym.</p>
    </>
  );
}
