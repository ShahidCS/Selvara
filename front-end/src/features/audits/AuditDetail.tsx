import Link from "next/link";
import { adminLog } from "@/lib/adminAudit";
import { Chip, Empty, Icon, KpiStrip, KpiTile, Page, StatusChip, Table , SeverityBars, IconAction } from "@/components/ui";
import { useApp, useData, useModState, bumpData } from "@/lib/store";
import { wsLog } from "@/lib/audit";
import { downloadText } from "@/lib/format";
import { safeFileName } from "@/lib/security";
import { useGo } from "@/lib/route";
import { useLayer } from "@/hooks/useLayer";
import { API_ON, modAllowed } from "@/lib/rbac";
import { askReason } from "@/components/kit/ReasonDialog";
import { runPack } from "@/components/kit/TableExport";
import { ENGAGEMENT_REPORT } from "@/lib/reportPacks";
import * as svc from "@/services/audits";
import { NOT_HANDED_OVER } from "@/lib/engagementWork";
import { AddPbcForm, AuditReportBody, openDraftFinding, openEndAccess, openRaiseIr, openRejectFinding, openRespondIr, openRevokeAccess } from "./AuditModals";
import { hasRole } from "@/lib/sod";
import { attempt } from "./util";
import { SharedTab } from "./SharedTab";
import { SnapshotDownload } from "./SnapshotDownload";
import { AssignedAuditors } from "./AssignedAuditors";
import { TestResultChip, engagementText, itemsText, openEngagementPeriod, openDrawSample, openGrantAccess, openRedrawSample, openTestFacts, openTestResult } from "./EngagementForms";
import { ActivityPanel, useCanSeeActivity } from "@/components/kit/ActivityPanel";
import { RecordStamps } from "@/components/ui";
import { stampsOf } from "@/services/activity";
import { openRequestEvidence } from "@/components/kit/EvidenceRequestForm";
import { requestPath, whyCannotRequestFor } from "@/services/evidenceRequests";

/* eslint-disable @typescript-eslint/no-explicit-any */
const TABS: [string, string][] = [["over", "Overview"], ["pbc", "Requests (PBC)"], ["ir", "Information requests"], ["tests", "Control testing"], ["findings", "Findings"], ["shared", "Shared with the auditor"]];
const STAGE_TONE: Record<string, string> = { Planned: "info", Fieldwork: "warn", Reporting: "warn", Complete: "ok" };
export const StageChip = ({ st }: { st: string }) => <Chip cls={STAGE_TONE[st] || "neutral"} icon={st === "Complete" ? "check" : "clock"}>{st}</Chip>;
/** Management (admin/owner base roles, so admin2 too) owns the organisation's audit records. Auditors and everyone else are read-only (deny by default). The API must enforce this again. */
export const auditCanManage = (role: string) => hasRole(role, "admin", "owner");
/* Each record shows its own status word once, with a tone and an icon (never colour alone). */
const PBC_CHIP: Record<string, [string, string]> = { Received: ["ok", "check"], Outstanding: ["bad", "alert"], Requested: ["warn", "clock"] };
const PbcChip = ({ s }: { s: string }) => { const [c, i] = PBC_CHIP[s] || ["neutral", "dot"]; return <Chip cls={c} icon={i}>{s}</Chip>; };
/** What the PBC button does next (the service cycles Requested, Outstanding, Received, then back to Requested). */
const PBC_NEXT: Record<string, [string, string]> = { Requested: ["Mark outstanding", "alert"], Outstanding: ["Mark received", "check"], Received: ["Reopen", "refresh"] };
const IR_CHIP: Record<string, [string, string]> = { Open: ["warn", "clock"], Answered: ["info", "check"], Closed: ["ok", "check"] };
const IrChip = ({ s }: { s: string }) => { const [c, i] = IR_CHIP[s] || ["neutral", "dot"]; return <Chip cls={c} icon={i}>{s}</Chip>; };

export function AuditNotFound() {
  return <Page title="Audit not found" back={{ href: "/ws/audits", label: "Audits" }}><Empty icon="audits" title="No such audit">There is no audit with that ID, or it is not assigned to you. It may have been removed, or the link may be wrong.</Empty></Page>;
}

export function AuditDetail({ id }: { id: string }) {
  useData();
  const L = useLayer(); const go = useGo();
  const role = useApp((s) => s.role);
  const [tab, setTab] = useModState("audits.tab", "over"); const history = useCanSeeActivity("audit");
  const rec = svc.findAudit(id);
  if (!rec || !svc.auditorMaySee(rec)) return <AuditNotFound />; // an auditor sees only the engagements they lead or are assigned to (production: the server sends no other)
  const a = svc.auditSeen(svc.auditInit(rec)); // an auditor: without an earlier auditor's work that was not handed over
  const canManage = auditCanManage(role);
  const manageWhy = svc.whyCannotManage() || svc.whyLocked(a); // GAP-026: the lock reason once complete
  const audWhy = svc.whyCannotAuditorAct(a);
  // owner decision 2026-12-06: closing an information request and the report stay with the engagement's lead auditor
  const closeWhy = hasRole(role, "auditor") ? svc.whyCannotLeadAct(a, "closeIr") : audWhy;
  const reportWhy = svc.whyCannotReport(a);
  const completeWhy = svc.whyCannotComplete(a);
  const dis = (why: string | null) => ({ disabled: !!why, title: why || undefined });
  const open = a.findings.filter(svc.isOpenFinding).length;
  // phase 4c follow-up (decision B): evidence for the engagement itself ("Q3 board minutes"), by its live auditor or management
  const askWhy = whyCannotRequestFor(a.id);
  const askEvidence = () => openRequestEvidence(L, { engagementId: a.id, label: `${a.id} ${a.name}` }, (rid) => go(requestPath(encodeURIComponent(rid))));

  const grant = () => openGrantAccess(L, a);
  const end = () => openEndAccess(L, id, svc.needsCloseReason(a));
  const revoke = () => openRevokeAccess(L, id, a.access?.auditor ?? "");
  /* GAP-025: freezing locks what the engagement shares until it is complete, so it is confirmed first */
  const sh = svc.sharedOf(a);
  const freeze = () => askReason(L, { title: `Freeze populations for ${a.name}?`, label: "", confirm: "Freeze populations",
    intro: <p style={{ margin: 0 }}>The {sh.controls.length} control(s), {sh.evidence.length} evidence item(s) and {sh.policies.length} polic{sh.policies.length === 1 ? "y" : "ies"} shared with this engagement are locked: nobody can change or delete them until the engagement is complete. What is shared, risk register snapshots included, is closed too: nothing can be withdrawn, and only evidence an auditor asks for through an evidence request can still be added. There is no unfreeze.</p>,
    run: async () => { await svc.freezePopulations(id); wsLog("audit.populations.frozen", a.name, "Audit"); bumpData(); return "Populations frozen for " + a.name; } });
  const next = svc.nextStage(a); const nextIsComplete = next === "Complete"; const endsAccess = nextIsComplete && a.auditorAccess === "granted"; // completing also ends live access
  /* Completing locks the engagement, so it is confirmed first. Any other move happens at once and the toast offers Undo (the service checks
     and audits the undo as it does the move). */
  const undo = (from: string, to: string) => attempt(L, async () => {
    const r = await svc.revertStage(id, from);
    L.toast(`${a.name} moved back to ${r?.stage ?? to}`); bumpData();
  });
  const advance = () => nextIsComplete ? askReason(L, { title: `Complete ${a.name}?`, label: svc.needsCloseReason(a) ? "Reason for closing with open findings or outstanding requests" : "Closing note (optional)", min: svc.needsCloseReason(a) ? 10 : 0, max: 500, confirm: "Complete engagement",
    intro: "Completing locks the engagement: its requests, findings and shared records can no longer change, except that a finding still closes or reopens with its linked issue. This cannot be undone.", run: async (why) => { await svc.advanceStage(id, why); return a.name + " completed"; } }) : attempt(L, async () => {
    const from = a.stage; const r = await svc.advanceStage(id);
    if (r) { L.toast(`${a.name} moved to ${r.stage}`, "ok", { action: { label: "Undo", run: () => undo(r.stage, from) } }); bumpData(); }
  });
  const cycle = (pid: string) => attempt(L, async () => {
    const r = await svc.cyclePbc(id, pid);
    if (r) { wsLog("audit.pbc.updated", a.name + ": " + r.id + " " + r.status, "Audit"); bumpData(); }
  });
  const promote = (fid: string) => attempt(L, async () => {
    const r = await svc.promoteFinding(id, fid);
    if (r) { L.toast("Issue " + r.iid + " created from finding"); bumpData(); }
  });
  const addPbc = () => L.openModal("Add request", (close) => <AddPbcForm L={{ ...L, closeLayer: close }} id={id} onAdded={() => setTab("pbc")} />);
  const report = () => L.openModal("View audit report", <AuditReportBody id={id} />,
    <>
      <button className="btn btn-primary" onClick={() => attempt(L, async () => {
        const txt = await runPack(L, ENGAGEMENT_REPORT, (token) => svc.exportReport(id, token)); if (txt === null) return;
        downloadText(safeFileName(a.id + "-report.txt", "audit-report.txt"), txt);
        if (!API_ON) adminLog("audit.report.generated", a.name, { categories: ["Audit"], basis: "Legal obligation" }); // production: the company's log (server)
        L.closeLayer(); L.toast(API_ON ? "Report exported (draft)" : "Report exported (demo)");
      })}><Icon name="download" />Export</button>
    </>);

  const opensIssues = modAllowed(role, "ws", "issues"); // an External Auditor reads the issue number, no more (owner decision 2026-12-29)
  // findings: a column only for a field some finding has
  const fDrafted = a.findings.some((f: any) => f.draftedBy), fRejected = a.findings.some((f: any) => f.status === "Rejected" && f.rejectedReason), fClosed = a.findings.some((f: any) => f.status === "Closed" && f.closedHow);
  let body;
  if (tab === "over") {
    body = (
      <div>
        <KpiStrip label="Audit summary">
          <KpiTile label="Stage" value={a.stage} />
          <KpiTile label="Progress" value={a.progress + "%"} />
          <KpiTile label="Requests received" value={a.pbc.filter((p: any) => p.status === "Received").length + "/" + a.pbc.length} caption="Prepared-by-client requests" />
          <KpiTile label="Open findings" value={open} delta={open ? { tone: "bad", text: "Needs action" } : undefined} />
        </KpiStrip>
        <dl className="meta-grid cols2" style={{ marginTop: 14 }}>
          <dt>Scope</dt><dd>{a.scope}</dd><dt>Framework</dt><dd>{a.fw}</dd><dt>Auditor</dt><dd>{a.auditor}</dd><dt>Lead</dt><dd>{a.lead}</dd><dt>Engagement</dt><dd>{engagementText(a) ?? <span style={{ color: "var(--muted)" }}>Type and period not set</span>}{API_ON && canManage ? <> <IconAction icon="calendar" label={a.type ? "Change" : "Set"} sm {...dis(manageWhy || (a.populationsFrozen ? "The populations are frozen, so the period is fixed." : null))} onClick={() => openEngagementPeriod(L, a)} /></> : null}</dd><dt>Timeline</dt><dd>{a.period}</dd><dt>Opened</dt><dd>{a.opened}</dd>
        </dl>
        {/* gap G4: governance settings changed during the period this engagement covers (server: flagGovernanceChange) */}
        {Array.isArray(a.governanceChanges) && a.governanceChanges.length ? (
          <section aria-labelledby="gov-changes-h" className="card" style={{ boxShadow: "none", background: "var(--surface-2)", marginTop: 14 }}><div className="c-body">
            <div className="sectitle" id="gov-changes-h" style={{ margin: "0 0 6px" }}><Chip cls="warn" icon="alert">Flagged</Chip> Governance changes during the covered period</div>
            <ul style={{ margin: 0, paddingLeft: 18 }}>{(a.governanceChanges as { at: string; text: string }[]).slice(-20).reverse().map((g, i) => <li key={i}><span className="num">{String(g.at).slice(0, 16).replace("T", " ")} UTC</span> {g.text}</li>)}</ul>
          </div></section>
        ) : null}
        <div className="card" style={{ boxShadow: "none", background: "var(--surface-2)", marginTop: 14 }}><div className="c-body">
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            <div className="sectitle" style={{ margin: 0, flex: "1 1 auto" }}>Auditor access &amp; populations</div>
            {a.auditorAccess === "granted" ? <Chip cls="ok" icon="check">Auditor access granted</Chip> : a.auditorAccess === "ended" ? <Chip cls="neutral" icon={a.access?.revokeReason ? "x" : "check"}>{a.access?.revokeReason ? "Auditor access revoked" : "Auditor access ended"}</Chip> : <Chip cls="warn" icon="clock">Not yet shared with auditor</Chip>}
            {a.populationsFrozen ? <Chip cls="ok" icon="check">Populations frozen</Chip> : <Chip cls="neutral" icon="dot">Populations live</Chip>}
          </div>
          {API_ON && a.access?.auditor ? <p className="field help" style={{ margin: "0 0 8px" }}>{a.access.auditor}, {a.access.from} to {a.access.until}{a.access.endedAt ? ` (${a.access.revokeReason ? "revoked" : "ended"} ${a.access.endedAt} by ${a.access.endedBy}${a.access.revokeReason ? `: ${a.access.revokeReason}` : ""})` : ""}.{a.frozenAt ? ` Populations frozen ${String(a.frozenAt).slice(0, 10)} by ${a.frozenBy}.` : ""}</p> : null}
          <AssignedAuditors L={L} a={a} canManage={canManage} manageWhy={manageWhy} />
          {API_ON && a.snapshots?.length ? <div style={{ margin: "0 0 10px" }}><div className="sectitle" style={{ margin: "0 0 6px" }}>Risk register snapshots shared with the auditor</div>
            {a.snapshots.map((s: any) => <div key={s.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: "var(--type-body-sm-size)" }}><span className="num strong">{s.id}</span> {s.at} · {s.count} risks · SHA-256 {s.hash} <SnapshotDownload L={L} auditId={id} id={s.id} /></div>)}</div> : null}
          {canManage ? (
            <>
              <div className="btngrp">
                {(a.auditorAccess === "none" && (!API_ON || a.stage !== "Complete")) || (a.auditorAccess === "ended" && a.stage !== "Complete") ? <button className="btn btn-secondary sm" onClick={grant}><Icon name="ext" />Send to auditor</button> : null}
                {!a.populationsFrozen ? <button className="btn btn-secondary sm" {...dis(manageWhy)} onClick={freeze}><Icon name="check" />Freeze populations now</button> : null}
                {a.auditorAccess === "granted" && a.stage !== "Complete" ? <button className="btn btn-secondary sm" {...dis(completeWhy)} onClick={end}><Icon name="check" />Complete &amp; end auditor access</button> : null}
                {a.auditorAccess === "granted" && a.stage !== "Complete" ? <button className="btn btn-secondary sm" {...dis(manageWhy)} onClick={revoke}><Icon name="x" />Revoke auditor access</button> : null}
                {a.auditorAccess === "ended" && a.stage === "Complete" && a.populationsFrozen ? <span className="field help" style={{ margin: 0, alignSelf: "center" }}>Engagement closed and locked.</span> : null}
              </div>
              {a.auditorAccess === "granted" && a.stage !== "Complete" && completeWhy ? <p className="field help" style={{ margin: "8px 0 0" }}>Cannot complete yet: {completeWhy}</p> : null}
              {a.stage !== "Complete" ? <p className="field help" style={{ margin: "8px 0 0" }}>{a.populationsFrozen ? "Populations are frozen: the controls, evidence and policies shared with this engagement cannot be changed, deleted or withdrawn until it is complete, and only evidence an auditor asked for can still be added. " : "Freezing populations locks the controls, evidence and policies shared with this engagement until it is complete, so the sampled records cannot change mid-audit. "}{API_ON ? "Complete & end auditor access completes the engagement and ends the auditor's access to it, including its framework and the items shared with them." : "Complete & end auditor access completes the engagement and revokes the external auditor’s read access, including the items shared with them."} Revoke auditor access ends it now without completing the engagement.</p> : null}
            </>
          ) : <p className="field help" style={{ margin: 0 }}>Read-only for your role. Management (admin/owner) manages auditor access, populations, stages and requests. Assigned auditors may raise information requests and draft findings; the lead auditor also closes requests and generates the report.</p>}
        </div></div>
      </div>
    );
  } else if (tab === "pbc") {
    body = (
      <>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
          <div className="sectitle" style={{ margin: 0 }}>Prepared-by-client requests</div>
          <span style={{ marginLeft: "auto" }}><IconAction icon="plus" label="Add request" sm {...dis(manageWhy)} onClick={addPbc} /></span>
        </div>
        {manageWhy && role !== "auditor" ? <p className="field help" role="note" style={{ margin: "0 0 8px" }}>{manageWhy}</p> : null}
        {a.pbc.length ? (
          <Table cols={[{ t: "ID" }, { t: "Request" }, { t: "Owner" }, { t: "Status" }, { t: "" }]}>
            {a.pbc.map((p: any) => (
              <tr key={p.id}><td className="strong num">{p.id}</td><td>{p.item}</td><td>{p.owner}</td><td><PbcChip s={p.status} /></td>
                <td className="r">{(() => { const [lbl, ic] = PBC_NEXT[p.status] || ["Next status", "check"]; return <button className="btn btn-ghost sm" style={{ whiteSpace: "nowrap" }} {...dis(manageWhy)} aria-label={`${lbl}: ${p.id}`} onClick={() => cycle(p.id)}><Icon name={ic} />{lbl}</button>; })()}</td></tr>
            ))}
          </Table>
        ) : <Empty icon="evidence" title="No requests yet">Add the evidence requests the auditor needs from the team.</Empty>}
      </>
    );
  } else if (tab === "ir") {
    body = (
      <>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
          <div className="sectitle" style={{ margin: 0 }}>Information requests</div>
          <span style={{ marginLeft: "auto" }}><IconAction icon="plus" label="Raise request" sm {...dis(audWhy)} onClick={() => openRaiseIr(L, id, a.name)} /></span>
        </div>
        {audWhy && a.irs.length ? <p className="field help" role="note" style={{ margin: "0 0 8px" }}>{role === "auditor" ? `Raise request: ${audWhy}` : "Only an external auditor assigned to the engagement raises information requests. You respond to them here."}</p> : null}
        {a.irs.length ? (
          <Table cols={[{ t: "ID" }, { t: "Request" }, { t: "Raised by" }, { t: "Raised on" }, { t: "Status" }, { t: "Response" }, { t: "" }]}>
            {a.irs.map((r: any) => (
              <tr key={r.id}><td className="strong num">{r.id}</td><td>{r.item}</td><td>{r.by}</td><td style={{ whiteSpace: "nowrap" }}>{r.at || <span style={{ color: "var(--muted)" }}>—</span>}</td>
                <td><IrChip s={r.status} /></td><td>{r.response || "—"}</td>
                <td className="r"><div className="btngrp" style={{ justifyContent: "flex-end" }}>
                  {r.status === "Open" ? <IconAction icon="check" label="Respond" sm {...dis(manageWhy)} onClick={() => openRespondIr(L, id, r.id)} /> : null}
                  {r.status !== "Closed" ? <button className="btn btn-ghost sm" {...dis(svc.whyLocked(a) || (API_ON && canManage && r.status === "Answered" ? null : closeWhy))} onClick={() => attempt(L, async () => { await svc.closeInformationRequest(id, r.id); L.toast("Request closed"); bumpData(); })}><Icon name="x" />Close</button> : null}
                </div></td></tr>
            ))}
          </Table>
        ) : <Empty icon="evidence" title="No information requests">{audWhy && role === "auditor" ? audWhy : "Auditors raise requests here; management responds."}</Empty>}
      </>
    );
  } else if (tab === "tests") {
    const testingWhy = a.stage === "Fieldwork" || a.stage === "Reporting" ? null : "Control testing takes place during fieldwork or reporting."; const steps = API_ON && a.tests.some((t: any) => svc.myTestStep(a, t));
    body = (
      <>
        <div className="sectitle" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>Control tests
          {API_ON && role === "auditor" ? <IconAction icon="plus" label="Draw a sample" sm {...dis(audWhy || testingWhy || (svc.sharedOf(a).controls.length ? null : "Management has not shared a control with this engagement yet."))} onClick={() => openDrawSample(L, a)} /> : null}</div>
        {a.tests.length ? (
          <Table cols={[{ t: "Test" }, { t: "Control" }, { t: "Procedure" }, { t: "Sample" }, { t: "Items" }, { t: "Result" }, { t: "Note" }, ...(steps ? [{ t: "" }] : [])]}>
            {a.tests.map((t: any) => (
              <tr key={t.id}><td className="strong num">{t.id}</td><td className="num">{t.ctrl}</td><td>{t.procedure ?? ""}</td>
                <td className="num">{t.population ? `${t.sample} of ${t.population}` : ""}{t.redraws?.length ? <div className="field help" style={{ margin: 0 }}>Drawn again {t.redraws.length === 1 ? "once" : `${t.redraws.length} times`}: {t.redraws.at(-1).reason}</div> : null}</td>
                <td className="num" style={{ whiteSpace: "normal", minWidth: 120 }} >{t.picked ? <>{itemsText(t.picked)} <button className="btn btn-ghost sm" aria-label={`Details: ${t.id}`} onClick={() => openTestFacts(L, t)}><Icon name="eye" />Details</button></> : ""}</td>
                <td><TestResultChip result={t.result} /></td><td>{t.note}</td>
                {steps ? <td className="r">{svc.myTestStep(a, t) ? <div className="btngrp" style={{ justifyContent: "flex-end" }}>
                  <button className="btn btn-secondary sm" {...dis(testingWhy)} aria-label={`Record result: ${t.id}`} onClick={() => openTestResult(L, a, t)}><Icon name="check" />Record result</button>
                  <button className="btn btn-ghost sm" {...dis(testingWhy)} aria-label={`Draw again: ${t.id}`} onClick={() => openRedrawSample(L, a, t)}><Icon name="refresh" />Draw again</button></div> : null}</td> : null}</tr>
            ))}
          </Table>
        ) : <Empty icon="controls" title="No tests recorded">Control testing begins once fieldwork is underway.</Empty>}
      </>
    );
  } else if (tab === "shared") {
    body = <SharedTab L={L} a={a} canManage={canManage} canRequest={!askWhy} />;
  } else if (tab === "activity" && history) {
    body = <ActivityPanel kind="audit" id={a.id} />;
  } else {
    body = (
      <>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
          <div className="sectitle" style={{ margin: 0 }}>Findings</div>
          <span style={{ marginLeft: "auto" }}><IconAction icon="plus" label="Draft finding" sm {...dis(audWhy)} onClick={() => openDraftFinding(L, id, a.name)} /></span>
        </div>
        {audWhy && a.findings.length ? <p className="field help" role="note" style={{ margin: "0 0 8px" }}>{role === "auditor" ? `Draft finding: ${audWhy}` : "Only an external auditor assigned to the engagement drafts findings. You accept or decline them here."}</p> : null}
        {a.findings.length ? (
          <Table cols={[{ t: "ID" }, { t: "Finding" }, { t: "Recommendation" }, { t: "Severity" }, { t: "Status" }, ...(fDrafted ? [{ t: "Drafted by" }] : []), ...(fRejected ? [{ t: "Decline reason" }] : []), ...(fClosed ? [{ t: "Closed on" }, { t: "Closed by" }, { t: "How closed" }] : []), { t: "Linked issue" }, { t: "" }]}>
            {a.findings.map((f: any) => (
              <tr key={f.id}>
                <td className="strong num">{f.id}</td>
                <td>{f.title}</td><td style={{ whiteSpace: "normal", minWidth: 200 }}>{f.rec || <span style={{ color: "var(--muted)" }}>—</span>}</td>
                <td><SeverityBars level={f.sev} /></td><td><StatusChip s={f.status} /></td>
                {fDrafted ? <td>{f.draftedBy ? f.draftedBy : <span style={{ color: "var(--muted)" }}>—</span>}</td> : null}
                {fRejected ? <td style={{ whiteSpace: "normal", minWidth: 180 }}>{f.status === "Rejected" && f.rejectedReason ? f.rejectedReason : <span style={{ color: "var(--muted)" }}>—</span>}</td> : null}
                {fClosed ? (f.status === "Closed" && f.closedHow ? <><td style={{ whiteSpace: "nowrap" }}>{f.closedAt || <span style={{ color: "var(--muted)" }}>—</span>}</td><td>{f.closedBy || <span style={{ color: "var(--muted)" }}>—</span>}</td><td>{f.closedHow}</td></> : <><td>{<span style={{ color: "var(--muted)" }}>—</span>}</td><td>{<span style={{ color: "var(--muted)" }}>—</span>}</td><td>{<span style={{ color: "var(--muted)" }}>—</span>}</td></>) : null}
                <td className="num">{f.issue ? !opensIssues ? f.issue : <Link href={`/ws/issues/${encodeURIComponent(f.issue)}`} onClick={(e) => { e.preventDefault(); go(`/ws/issues/${encodeURIComponent(f.issue)}`); }}>{f.issue}</Link> : <span style={{ color: "var(--muted)" }}>—</span>}</td>
                <td className="r">{f.issue || f.status === "Closed" || f.status === "Rejected" ? null : (
                  <div className="btngrp" style={{ justifyContent: "flex-end" }}>
                    <button className="btn btn-ghost sm" {...dis(manageWhy)} onClick={() => promote(f.id)}><Icon name="plus" />{f.status === "Draft" ? "Accept into issue" : "Create issue"}</button>
                    {f.status === "Draft" ? <button className="btn btn-ghost sm" {...dis(manageWhy)} onClick={() => openRejectFinding(L, id, f.id)}><Icon name="x" />Decline</button> : null}
                  </div>)}</td>
              </tr>
            ))}
          </Table>
        ) : <Empty icon="check" title="No findings">{audWhy && role === "auditor" ? `No findings have been raised for this audit. ${audWhy}` : "No findings have been raised for this audit."}</Empty>}
      </>
    );
  }

  return (
    <Page title={a.name} sub={`${a.fw} · ${a.auditor} · ${a.lead}`} back={{ href: "/ws/audits", label: "Audits" }} acts={
      <>
        <StageChip st={a.stage} />
        {!askWhy ? <IconAction icon="evidence" label="Request evidence" onClick={askEvidence} /> : null}
        <IconAction icon="reports" label="Generate report" {...dis(reportWhy)} onClick={report} />
        {a.stage !== "Complete" && next ? <button className="btn btn-primary" {...dis(manageWhy || (nextIsComplete ? completeWhy : null))} onClick={endsAccess ? end : advance}><Icon name="check" />{endsAccess ? "Complete & end auditor access" : nextIsComplete ? "Complete engagement" : `Move to ${next}`}</button> : null}
      </>}>
      <div className="card">
        <div className="c-head" style={{ padding: "0 8px" }}>
          <div className="tabs" role="tablist" aria-label="Audit sections" style={{ overflowX: "auto", flexWrap: "nowrap", maxWidth: "100%", scrollbarWidth: "thin" }}>
            {(history ? [...TABS, ["activity", "Activity"] as [string, string]] : TABS).map((t) => (
              <button key={t[0]} className="tab" role="tab" id={`aud-tab-${t[0]}`} aria-controls="audDtBody" aria-selected={tab === t[0]} style={{ whiteSpace: "nowrap", flex: "0 0 auto" }} onClick={() => setTab(t[0])}>
                {t[1]}{t[0] === "findings" && a.findings.length ? <> <span className="tag" style={{ marginLeft: 4 }}>{a.findings.length}</span></> : null}
              </button>
            ))}
          </div>
        </div>
        <div className="c-body scroll" id="audDtBody" role="tabpanel" aria-labelledby={`aud-tab-${tab}`}><RecordStamps stamps={stampsOf("audit", a, API_ON)} />{a.earlierHeld ? <p className="banner info" role="note" style={{ margin: "0 0 12px" }}>{NOT_HANDED_OVER}</p> : null}{body}</div>
      </div>
    </Page>
  );
}
