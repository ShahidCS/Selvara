/* Shared by the production screens that use the server's four-eyes engine (Team & Rules, Admin Console): the requests table, the reason
   dialog for a decision, and the box that shows an invitation link once. The server decides every rule and explains a refusal (`block`);
   these components only show it. */
import { useEffect, useState } from "react";
import { Chip, DataTable, Empty, Icon, RowActions, StatusChip, type DTColumn, type DTExport } from "@/components/ui";
import { ResetFacts } from "@/components/kit/ResetFacts";
import { useLayer } from "@/hooks/useLayer";
import { TIER_LABEL, type GovernanceDiff } from "@/lib/governance";
import { closeHoldWhy } from "@/lib/retention";
import { ASSIST_NOW_YOURS, REASON_MIN } from "@/lib/rules";
import { SodError } from "@/lib/sod";
import { bumpData, useData } from "@/lib/store";
import { ApiError } from "@/services/http";
import type { ApprovalItem } from "@/services/team";
import { ApproverReasons, ReasonGiven } from "./requestReasons";
import { WhileClosing } from "@/components/kit/ClosingBanner";

/** The server's own words for a refusal (it never sends internal details); anything else gets the fallback. */
export const apiMessage = (e: unknown, fallback: string) => ((e instanceof ApiError && e.status > 0 && e.status < 500) || e instanceof SodError ? (e as Error).message : fallback);
export const utcMin = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

type Decide = (id: string, decision: "approve" | "reject" | "withdraw", reason?: string, kind?: string) => Promise<unknown>;

/** Invitation links go only by email (never to the inviter's browser). Says why one was not sent, so the admin can try again later. */
export function notSentText(email: string, mail?: string) {
  return mail === "rate limited" ? `The invitation to ${email} was not sent: too many emails to that address in the last hour. Try again later.`
    : mail === "failed" ? `The invitation to ${email} could not be emailed just now. Try again in a few minutes.`
    : `The invitation to ${email} was not sent: email is not set up for this platform yet. Ask the platform team to set it up, then send it again.`;
}

/** Who approved, or who rejected; an older rejection does not say, so it points to the log. */
export const decidedBy = (a: Pick<ApprovalItem, "status" | "votes" | "rejectedBy">) => (a.status === "Rejected" ? a.rejectedBy || "See the audit log" : a.votes.map((x) => x.by).join(", "));

/** Four-eyes requests: approve or reject with a reason, withdraw your own; a request you may not decide shows why. `exportAs`: the table's
 *  Export (phase 3c-1, Team & Rules: useTableExport("approvals")), when the page offers one. */
export function RequestsTable({ id, load, decide, note, exportAs, withdrawLock }: { id: string; load: () => Promise<ApprovalItem[]>; decide: Decide; note: string; /** Why the person cannot withdraw this request now. */ withdrawLock?: (a: ApprovalItem) => string | undefined; exportAs?: DTExport<ApprovalItem> | null }) {
  const v = useData(); const L = useLayer();
  const [rows, setRows] = useState<ApprovalItem[] | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; load().then((x) => { if (on) { setRows(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the requests")); }); return () => { on = false; }; }, [v, load]);
  const withdraw = async (a: ApprovalItem) => { try { await decide(a.id, "withdraw", "", a.kind); bumpData(); L.toast("Request withdrawn"); } catch (x) { L.toast(apiMessage(x, "Could not withdraw the request"), false); } };
  const chip = (s: ApprovalItem["status"]) => (s === "Pending" ? <Chip cls="warn" icon="clock">Pending</Chip> : <StatusChip s={s} />);
  const open = (a: ApprovalItem, d: "approve" | "reject") => L.openModal(d === "approve" ? "Approve request" : "Reject request", (close) => <DecideRequest a={a} decision={d} decide={decide} close={close} />);
  const cols: DTColumn<ApprovalItem>[] = [
    { key: "title", header: "Request", value: (a) => a.title, locked: true, render: (a) => <span className="strong">{a.title}{a.assisted ? <> <Chip cls="info" icon="shieldcheck">Platform staff decide</Chip></> : null}{a.holds?.length ? <> <Chip cls="warn" icon="alert">Legal hold</Chip></> : null}</span> },
    { key: "by", header: "Requested by", value: (a) => a.requestedBy, render: (a) => a.requestedBy },
    { key: "status", header: "Status", value: (a) => a.status, render: (a) => chip(a.status) },
    { key: "when", header: "Requested", nowrap: true, value: (a) => a.createdAt, render: (a) => <span className="num">{utcMin(a.createdAt)}</span> },
    { key: "dec", header: "Decided by", value: (a) => decidedBy(a), render: (a) => (a.votes.length && a.status !== "Rejected" ? <ApproverReasons votes={a.votes} label="" /> : decidedBy(a)) || <span style={{ color: "var(--muted)" }}>—</span> },
    { key: "reason", header: "Rejection reason", value: (a) => (a.status === "Approved" ? "" : a.reason ?? ""), emptyWhen: (a) => a.status === "Approved" || !a.reason, render: (a) => (a.status !== "Approved" && a.reason) || <span style={{ color: "var(--muted)" }}>—</span> },
    { key: "act", header: "Actions", render: (a) => (a.status !== "Pending" ? null : <WhileClosing>{a.mine ? (<>
      {a.block === ASSIST_NOW_YOURS ? <span className="field help" style={{ margin: "0 0 4px", display: "block" }}>{a.block}</span> : null}
      <button className="btn btn-ghost sm" aria-label={`Withdraw: ${a.title}`} disabled={!!withdrawLock?.(a)} title={withdrawLock?.(a)} onClick={() => withdraw(a)}><Icon name="x" />Withdraw</button>
    </>) : a.block ? <span className="field help" style={{ margin: 0 }}>{a.block}</span> : (
      <RowActions of={a.title} actions={[
        { label: "Approve", icon: "check", name: `Approve: ${a.title}`, run: () => open(a, "approve") },
        { label: "Reject", icon: "x", name: `Reject: ${a.title}`, run: () => open(a, "reject") },
      ]} />)}</WhileClosing>) },
  ];
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!rows) return <p style={{ color: "var(--muted)" }}>Loading requests…</p>;
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>{note}</p>
      {rows.length ? <DataTable<ApprovalItem> id={id} label="Requests" rows={rows} rowKey={(a) => a.id} columns={cols} searchText={(a) => `${a.title} ${a.requestedBy} ${a.status}`} export={exportAs} />
        : <Empty compact icon="check" title="No requests yet">Requests that need a second person appear here.</Empty>}
    </>
  );
}

/** BP-010: the company's active legal holds, on the requests and screens that close it. The server refuses; this only says why. */
export function LegalHoldNote({ holds, suspended = false }: { holds: string[]; suspended?: boolean }) {
  return <p className="field help" style={{ marginTop: 0 }}><Chip cls="warn" icon="alert">Legal hold</Chip> {holds.join(", ")}. {closeHoldWhy(suspended)}.</p>;
}

/** What a request changes in a company's tier and setting locks: what the approver reads before deciding. */
export function GovernanceFacts({ g }: { g: GovernanceDiff }) {
  return (
    <div style={{ margin: "0 0 10px" }}>
      <p style={{ margin: "0 0 6px" }}>Plan tier: {g.from === g.to ? <><strong>{TIER_LABEL[g.to]}</strong> (no change)</> : <>{TIER_LABEL[g.from]} → <strong>{TIER_LABEL[g.to]}</strong></>}</p>
      {g.locks.length ? <><p style={{ margin: "0 0 4px" }}>Locked settings ({g.locks.length}). The company keeps each at its value in force and cannot change it:</p>
        <ul style={{ margin: "0 0 6px", paddingInlineStart: 18 }}>{g.locks.map((x) => <li key={x.label}><strong>{x.label}</strong> <Chip cls={x.isNew ? "warn" : "neutral"} icon="lock">{x.isNew ? "New lock" : "Locked already"}</Chip><br /><span className="field help">{x.area}. Reason the company reads: {x.reason}</span></li>)}</ul></>
        : <p style={{ margin: "0 0 4px" }}>No setting is locked.</p>}
      {g.released.length ? <p style={{ margin: 0 }}>Lock removed: {g.released.join(", ")}.</p> : null}
    </div>
  );
}
function DecideRequest({ a, decision, decide, close }: { a: ApprovalItem; decision: "approve" | "reject"; decide: Decide; close: () => void }) {
  const L = useLayer();
  const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (reason.trim().length < REASON_MIN) { setErr(`Give a reason of at least ${REASON_MIN} characters.`); return; }
    setBusy(true);
    try { const r = (await decide(a.id, decision, reason)) as { warning?: string } | undefined; close(); bumpData(); L.toast(decision === "approve" ? r?.warning ? `Approved. ${r.warning}` : "Approved and applied" : "Request rejected"); }
    catch (e) { setErr(apiMessage(e, "Could not record the decision")); setBusy(false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 6px" }}><strong>{a.title}</strong></p>
      <p className="field help" style={{ marginTop: 0 }}>Requested by {a.requestedBy} on {utcMin(a.createdAt)}.</p>
      {a.review ? <ResetFacts r={a.review} /> : null}
      {(a.asked && !a.review) || a.votes.length ? <div style={{ margin: "0 0 10px" }}><ReasonGiven by={a.requestedBy} reason={a.review ? "" : a.asked ?? ""} /><ApproverReasons votes={a.votes} /></div> : null}
      {a.governance ? <GovernanceFacts g={a.governance} /> : null}
      {a.holds?.length ? <LegalHoldNote holds={a.holds} /> : null}
      <div className="field"><label htmlFor="dr-reason">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="dr-reason" data-focus rows={3} maxLength={300} style={{ resize: "vertical" }} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "dr-err" : undefined} /></div>
      <p className="field help errmsg" id="dr-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className={`btn ${decision === "approve" ? "btn-primary" : "btn-danger"}`} disabled={busy} onClick={go}>{decision === "approve" ? "Approve" : "Reject"}</button>
      </div>
    </>
  );
}
