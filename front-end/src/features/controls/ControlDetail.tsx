import { LinkedIncidents } from "@/components/kit/LinkedIncidents";
import { inAuditorScope } from "@/services/audits";
import { mappedFws } from "@/lib/data";
import { ArchivedNotice, openArchive, openDelete, openRestore } from "./ControlLifecycle";
import { RequirementsSatisfied } from "./MappingViews";
import { bumpData, setModState, useApp, useData } from "@/lib/store";
import { iAm, uiMessage } from "@/lib/grcSod";
import { API_ON, modAllowed } from "@/lib/rbac";
import { getActor, hasRole } from "@/lib/sod";
import { openIssuesOf } from "@/lib/metrics";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { MemberSelect } from "@/components/kit/MemberSelect";
import { useGo } from "@/lib/route";
import { Chip, Empty, ExportMenu, Icon, Page, RowActions, StatusChip, When } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import * as svc from "@/features/controls/services/controls";
import { ctrlJira, ctrlWorkpaper, openAttestModal, openMappingModal, openUnmap, testChip } from "./controlDialogs";
import { openReasonModal, openStatusModal } from "./exceptionModals";
import { RecordTabs } from "@/components/kit/ActivityPanel";
import { stampsOf } from "@/services/activity";
import { openRequestEvidence } from "@/components/kit/EvidenceRequestForm";
import { requestPath, whyCannotRequest } from "@/services/evidenceRequests";
import { archivedControlBlock, issueWriteBlock, PASS_MANUAL_NOTE } from "@/lib/rulesWs";

/** A control as a page (`/ws/controls/:id`): attestation, status, exceptions, mappings and linked tests. Same service calls as the old drawer; the short dialogs
 *  (attestation, mapping, status change, exception decision) stay dialogs, and requesting an exception is a form page. */
export function ControlDetail({ id }: { id: string }) {
  useData(); const role = useApp((s) => s.role);
  const L = useLayer(); const go = useGo();
  const back = { href: "/ws/controls", label: "Controls" };
  const c = inAuditorScope("controls", id) ? svc.anyControl(id) : undefined; // outside an auditor's scope it does not exist for them
  if (!c) return <Page title="Control not found" back={back}><Empty icon="controls" title="No such control">There is no control with the ID &ldquo;{id}&rdquo;. It may have been removed, or the link may be wrong.</Empty></Page>;
  svc.sweepExceptions();
  const gone = archivedControlBlock(c); // BP-015: an archived control is read-only
  const attestWhy = gone || svc.whyCannotAttest(c), statusWhy = gone || svc.whyCannotSetStatus(c), manageWhy = svc.whyCannotManage(), mapWhy = gone || manageWhy, excWhy = gone || svc.whyCannotRequestException();
  const ticketWhy = gone || svc.whyCannotTicket(); const waiting = c.archived ? svc.pendingRestore(c.id) : undefined;
  // WS4: "Request evidence" asks a colleague for evidence (an evidence request with an assignee, a due date and instructions)
  const askWhy = gone || whyCannotRequest();
  const askEvidence = () => openRequestEvidence(L, { controlId: c.id, label: `${c.id} ${c.title}` }, (rid) => go(requestPath(encodeURIComponent(rid))));
  const refresh = () => bumpData();
  const dis = (why: string | null) => ({ disabled: !!why, title: why || undefined });
  const tests = svc.allTestsFor(c.id);
  const att = c.attestation;
  const keys = mappedFws(c);
  const reqN = keys.reduce((a, k) => a + c.map[k].length, 0);
  const excs = svc.exceptionsOf(c);

  return (
    <Page title={c.title} rid={c.id} back={back} acts={<>
      {c.archived ? <Chip cls="neutral" icon="archive">Archived</Chip> : null}
      {c.custom ? <span className="tag">Custom</span> : null}
      <ExportMenu of={c.id} items={[{ label: "Export workpaper", run: () => ctrlWorkpaper(L, id) }]} />
      <RowActions of={c.id} actions={[
        { label: "Create Tasklane ticket", icon: "ext", whyNot: ticketWhy, run: () => ctrlJira(L, id) },
        API_ON ? { label: "Change owner", icon: "user", whyNot: mapWhy, run: () => L.openModal("Change owner", (close) => <OwnerForm id={c.id} current={c.ownerId} close={close} intro={<><strong>{c.title}</strong> ({c.id}) is owned by {c.owner}.</>} />) } : null,
        c.archived ? { label: "Restore control", icon: "refresh", whyNot: manageWhy || (waiting ? "Restoring it already waits for approval." : null), run: () => openRestore(L, c) }
          : { label: "Archive control", icon: "archive", whyNot: manageWhy, run: () => void openArchive(L, c) },
        c.custom ? { label: "Delete control", icon: "trash", whyNot: manageWhy, run: () => void openDelete(L, c, () => go("/ws/controls")) } : null, // only one added by hand can have been a mistake
      ]} />
      <button className="btn btn-primary" {...dis(askWhy)} onClick={askEvidence}>Request evidence</button>
    </>}>
      <RecordTabs kind="control" id={c.id} stamps={stampsOf("control", c, API_ON)}>
      <div className="scroll rec-scroll">
        {c.archived ? <ArchivedNotice L={L} c={c} /> : null}
        <div className="rec-grid">
          <div className="rec-main">
            <div className="card" data-tour="control-mappings"><div className="c-head"><h2>Requirements satisfied</h2><span className="sub">{reqN}</span></div><div className="c-body">
              {keys.length ? <RequirementsSatisfied c={c} onRemove={mapWhy ? undefined : (fw, req) => openUnmap(L, id, fw, req)} /> : <Empty compact icon="controls" title="No mappings">Map this control to a framework requirement to count it there.</Empty>}
              <div style={{ marginTop: 10 }}><button className="btn btn-ghost sm" {...dis(mapWhy)} onClick={() => openMappingModal(L, id)}><Icon name="plus" />Add mapping</button></div>
            </div></div>

            <div className="card"><div className="c-head"><h2>Exceptions &amp; waivers</h2></div><div className="c-body">
              {excs.length ? excs.map((x) => {
                const st = svc.exceptionState(x); const dw = gone || svc.whyCannotDecideException(c, x);
                return (
                  <div key={x.id} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: "8px 10px", marginBottom: 6 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><span className="tag num">{x.id}</span><StatusChip s={st === "Active" ? "Approved" : st === "Expired" ? "Overdue" : st} /><span style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>until {x.expires}, requested by {x.requestedBy}</span></div>
                    <div style={{ fontSize: "var(--type-body-sm-size)", marginTop: 4 }}>{x.reason}</div>
                    <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--muted)" }}>Compensating control: {x.compensating}</div>
                    {st === "Rejected" && x.decidedBy ? <div style={{ fontSize: "var(--type-body-sm-size)", marginTop: 4 }}>Rejected by {x.decidedBy}: {x.decidedReason}</div> : null}
                    {st === "Pending" ? (
                      <div className="btngrp" style={{ marginTop: 6 }}>
                        <button className="btn btn-primary btn-decide sm" {...dis(dw)} onClick={() => openReasonModal(L, "Approve exception", "Approval reason", "Approve", async (r) => { await svc.decideException(id, x.id, "approve", r); return "Exception approved"; }, refresh, <>Exception <strong>{x.id}</strong>, requested by {x.requestedBy}.</>)}><Icon name="check" />Approve</button>
                        <button className="btn btn-secondary sm" {...dis(dw)} onClick={() => openReasonModal(L, "Reject exception", "Reason", "Reject", async (r) => { await svc.decideException(id, x.id, "reject", r); return "Exception rejected"; }, refresh, <>Exception <strong>{x.id}</strong>, requested by {x.requestedBy}.</>)}><Icon name="x" />Reject</button>
                      </div>) : null}
                    {st === "Pending" && dw ? <p className="field help" style={{ margin: "6px 0 0" }}>{dw}</p> : null}
                    {API_ON && st === "Pending" && iAm(x.requestedBy) ? <button className="btn btn-ghost sm" style={{ marginTop: 6 }} onClick={() => svc.withdrawException(id, x.id).then(() => L.toast("Exception request withdrawn")).catch((e) => L.toast(uiMessage(e), false))}><Icon name="x" />Withdraw request</button> : null}
                  </div>
                );
              }) : <Empty compact icon="check" title="No exceptions or waivers" />}
              <button className="btn btn-ghost sm" {...dis(excWhy)} onClick={() => go(`/ws/controls/${encodeURIComponent(id)}/exception`)}><Icon name="plus" />Request exception</button>
            </div></div>

            <div className="card"><div className="c-head"><h2>Linked tests</h2><span className="sub">{tests.length}</span></div><div className="c-body">
              {tests.length ? tests.map((t) => (
                <div key={t.id} className="listrow" role="button" tabIndex={0} style={{ border: "1px solid var(--line)", borderRadius: 8, marginBottom: 6, cursor: "pointer" }}
                  onClick={() => { setModState("controls.view", "tests"); go(`/ws/controls/test/${encodeURIComponent(t.id)}`); }}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setModState("controls.view", "tests"); go(`/ws/controls/test/${encodeURIComponent(t.id)}`); } }}>
                  <div className="fi"><div className="lt">{t.name}</div><div className="lm">{t.id}, {t.cadence}</div></div>{testChip(t.result)}
                </div>
              )) : <Empty compact icon="controls" title="No automated tests linked to this control" />}
            </div></div>
          </div>

          <aside className="rec-side">
            {/* the status leads the side column, above the details */}
            <div className="card"><div className="c-head"><h2>Status</h2><StatusChip s={c.status} /></div><div className="c-body">
              <p className="field help" style={{ marginTop: 0 }}>{c.status === "Pass" ? (tests.length ? "Every mapped test passes." : PASS_MANUAL_NOTE) : c.status === "Needs evidence" ? "The control is implemented but current evidence has not been attached for this period." : tests.some((t) => t.result === "Fail") ? "A mapped test is failing." : "The control is marked as failing."}</p>
              {c.status === "Fail" && modAllowed(role, "ws", "issues") ? <FailingIssues c={c} /> : null}
              {c.backingLost && !hasRole(role, "auditor") ? <p className="field help"><Icon name="clock" /> Held during an audit: {c.backingLost}. This Pass stays while the engagement holds the control frozen. When it is released, the control moves to Needs evidence unless other accepted evidence supports it.</p> : null}
              {tests.length ? <p className="field help">Status follows {tests.length} automated test{tests.length > 1 ? "s" : ""} and cannot be overridden manually. To accept a known gap, request an exception with a compensating control (approved by a different person).</p>
                : <div className="btngrp"><button className="btn btn-ghost sm" {...dis(statusWhy)} onClick={() => openStatusModal(L, id, refresh)}><Icon name="edit" />Change status (owner)</button></div>}
              {!tests.length && statusWhy ? <p className="field help" style={{ margin: "6px 0 0" }}>{statusWhy}</p> : null}
            </div></div>

            <div className="card"><div className="c-head"><h2>Details</h2></div><div className="c-body">
              <dl className="meta-grid"><dt>Domain</dt><dd>{c.domain}</dd><dt>Owner</dt><dd>{c.owner}</dd><dt>Frameworks mapped</dt><dd>{keys.length}</dd><dt>Tests</dt><dd>{tests.length}</dd></dl>
            </div></div>

            <LinkedIncidents kind="control" id={c.id} />
            <div className="card"><div className="c-head"><h2>Owner attestation</h2></div><div className="c-body">
              {att ? (
                <div className="card" style={{ boxShadow: "none", background: "var(--accent-weak)", borderColor: "transparent" }}><div className="c-body" style={{ padding: 11 }}>
                  <div style={{ fontWeight: 500 }}><Icon name="check" /> Attested by {att.by}</div>
                  <div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)", marginTop: 3 }}><When at={att.at} />: &quot;{att.note}&quot;</div>
                </div></div>
              ) : <Empty compact icon="controls" title="No current attestation">The control owner should confirm the control is designed and operating.</Empty>}
              <div style={{ marginTop: 8 }}><button className="btn btn-secondary sm" {...dis(attestWhy)} onClick={() => openAttestModal(L, id)}><Icon name="check" />Record attestation</button></div>
              {attestWhy ? <p className="field help" style={{ margin: "6px 0 0" }}>{attestWhy}</p> : null}
            </div></div>
          </aside>
        </div>
      </div>
      </RecordTabs>
    </Page>
  );
}

/** Who is working on a failing control: the open issues linked to it, or that there is none, with a new issue one step away for who may write them. */
function FailingIssues({ c }: { c: { id: string; archived?: unknown } }) {
  const go = useGo(); const open = openIssuesOf(c.id); const may = !c.archived && !issueWriteBlock(getActor().base);
  return (
    <div style={{ marginBottom: 8 }}>
      {open.length ? <><p className="field help" style={{ margin: "0 0 6px" }}>Open {open.length === 1 ? "issue" : "issues"} linked to this control:</p>
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: "var(--type-body-sm-size)" }}>{open.map((i) => <li key={i.id}><Link href={`/ws/issues/${encodeURIComponent(i.id)}`}>{i.id} {i.title}</Link></li>)}</ul></>
        : <p className="field help" style={{ margin: 0 }}>No open issue is linked to this control.</p>}
      {may ? <button className="btn btn-ghost sm" style={{ marginTop: 6 }} onClick={() => go(`/ws/issues/new?control=${encodeURIComponent(c.id)}`)}><Icon name="plus" />Open issue</button> : null}
    </div>
  );
}

/** Production: hands a control to another member (admin or owner; the server checks it and records the change). */
function OwnerForm({ id, current, close, intro }: { id: string; current: string; close: () => void; /** The first line: which control. */ intro: ReactNode }) {
  const L = useLayer(); const [owner, setOwner] = useState(current); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return; setBusy(true);
    try { await svc.setControlOwner(id, owner); close(); L.toast("Owner changed"); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 10px" }}>{intro}</p>
      <MemberSelect id="co-owner" value={owner} onChange={(v) => { setOwner(v); setErr(""); }} help="The owner attests to the control and changes its status when no test applies. You cannot make yourself the owner: another admin or owner assigns it to you." />
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <div className="btngrp" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || owner === current} onClick={save}>Change owner</button>
      </div>
    </>
  );
}
