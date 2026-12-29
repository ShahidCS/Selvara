import { SelectList } from "@/components/ui";
import { API_ON } from "@/lib/rbac";
import { MemberSelect, myMemberId, useMembers } from "@/components/kit/MemberSelect";
import { useState, type ReactNode } from "react";
import { LayerFoot } from "@/components/shell/LayerProvider";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { bumpData } from "@/lib/store";
import { wsLog } from "@/lib/audit";
import { clampText } from "@/lib/security";
import { getActor } from "@/lib/sod";
import * as svc from "@/services/audits";
import { attempt } from "./util";
import { engagementReport } from "@/lib/engagementReport";
import { askReason } from "@/components/kit/ReasonDialog";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const Req = () => <span style={{ color: "var(--bad-ink)" }}>*</span>;
const errStyle = (on: boolean) => ({ color: "var(--bad-ink)", display: on ? "block" : "none" });

/** "Add request" modal (source addPbc / savePbc). `onAdded` switches to the PBC tab. */
export function AddPbcForm({ L, id, onAdded }: { L: LayerApi; id: string; onAdded: () => void }) {
  const members = useMembers();
  const [item, setItem] = useState(""); const [owner, setOwner] = useState(getActor().name); const [ownerId, setOwnerId] = useState(() => myMemberId(members));
  const [err, setErr] = useState(false);
  const submit = () => attempt(L, async () => {
    const it = clampText(item, 300);
    if (!it) { setErr(true); return; }
    const a = svc.findAudit(id); if (!a) return;
    await svc.addPbc(id, { item: it, owner: clampText(owner, 80), ownerId: API_ON ? ownerId || myMemberId(members) : undefined });
    wsLog("audit.pbc.added", a.name + ": " + it, "Audit"); L.closeLayer(); L.toast("Request added"); onAdded(); bumpData();
  });
  const au = svc.findAudit(id);
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {au ? <p style={{ margin: 0 }}>For <strong>{au.name}</strong>.</p> : null}
        <div className="field"><label htmlFor="pbc-item">Request <Req /></label><input className="input" id="pbc-item" data-focus placeholder="e.g. Access review export" maxLength={300} value={item} onChange={(e) => setItem(e.target.value)} aria-invalid={err} aria-describedby={err ? "pbc-err" : undefined} /></div>
        {API_ON ? <MemberSelect id="pbc-owner" value={ownerId || myMemberId(members)} onChange={setOwnerId} noAuditors help="The owner is told and provides it." />
          : <div className="field"><label htmlFor="pbc-owner">Owner</label><input className="input" id="pbc-owner" placeholder="e.g. O. Hart" maxLength={80} value={owner} onChange={(e) => setOwner(e.target.value)} /></div>}
        <p className="field help" id="pbc-err" role={err ? "alert" : undefined} style={errStyle(err)}>Request description is required.</p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={L.closeLayer}>Cancel</button><button className="btn btn-primary" onClick={submit}>Add request</button></LayerFoot>
    </>
  );
}

/** "Audit report" summary modal body (source auditReport). Snapshot taken when opened, as in the source. */
export function AuditReportBody({ id }: { id: string }) {
  const rec = svc.findAudit(id);
  if (!rec) return null;
  const a = svc.auditSeen(rec); const open = a.findings.filter(svc.isOpenFinding).length;
  return (
    <div style={{ fontSize: "var(--type-body-sm-size)", lineHeight: "var(--type-body-sm-lh)" }}>
      <p style={{ margin: "0 0 10px" }}>For <strong>{a.name}</strong>.</p>
      <div className="sectitle" style={{ marginTop: 0 }}>Summary</div>
      <dl className="meta-grid">
        <dt>Requests received</dt><dd>{a.pbc.filter((p: any) => p.status === "Received").length} of {a.pbc.length}</dd>
        <dt>Tests run</dt><dd>{a.tests.filter((t: any) => t.result).length} ({a.tests.filter((t: any) => t.result === "Pass").length} pass, {a.tests.filter((t: any) => t.result === "Exception").length} exception)</dd>
        <dt>Open findings</dt><dd>{open}</dd>
      </dl>
      {/* the same sections as the file (lib/engagementReport.ts) */}
      {engagementReport(a, (_ref, _header, v) => String(v ?? "")).map((s) => (
        <section key={s.title} aria-label={s.title}><div className="sectitle">{s.title}</div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>{s.lines.map((l, i) => <li key={i} style={{ overflowWrap: "anywhere" }}>{l}</li>)}</ul></section>
      ))}
      <p className="field help" style={{ marginTop: 10 }}>Draft only. Compliance outputs require review by qualified compliance, legal or risk personnel before use.</p>
    </div>
  );
}

/** Shared small form: one text field + optional severity. Used for information requests, drafted findings and responses. */
function TextForm({ L, label, confirm, intro, help, min, sevs, recLabel, run }: {
  L: LayerApi; label: string; confirm: string; /** The first line: which record this is about. */ intro?: ReactNode; help?: string; min: number; sevs?: string[]; recLabel?: string;
  run: (v: { text: string; sev: string; rec: string }) => Promise<string>;
}) {
  const [text, setText] = useState(""); const [sev, setSev] = useState(sevs ? sevs[1] || sevs[0] : ""); const [rec, setRec] = useState(""); const [err, setErr] = useState("");
  const submit = () => attempt(L, async () => {
    const t = clampText(text, 500);
    if (t.length < min) { setErr(`${label} must be at least ${min} characters.`); return; }
    const m = await run({ text: t, sev, rec: clampText(rec, 500) }); L.closeLayer(); L.toast(m); bumpData();
  });
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {intro ? <p style={{ margin: 0 }}>{intro}</p> : null}
        {help ? <p style={{ margin: "0 0 8px" }}>{help}</p> : null}
        <div className="field"><label htmlFor="at-text">{label} <Req /></label><textarea className="input" id="at-text" data-focus rows={3} maxLength={500} style={{ resize: "vertical" }} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={!!err} /></div>
        {sevs ? <div className="field"><label htmlFor="at-sev">Severity</label><SelectList className="select" id="at-sev" value={sev} onChange={(e) => setSev(e.target.value)}>{sevs.map((x) => <option key={x}>{x}</option>)}</SelectList></div> : null}
        {recLabel ? <div className="field"><label htmlFor="at-rec">{recLabel}</label><input className="input" id="at-rec" maxLength={500} value={rec} onChange={(e) => setRec(e.target.value)} /></div> : null}
        <p className="field help" role="alert" style={errStyle(!!err)}>{err}</p>
      </div>
      <LayerFoot><button className="btn btn-secondary" onClick={L.closeLayer}>Cancel</button><button className="btn btn-primary" onClick={submit}>{confirm}</button></LayerFoot>
    </>
  );
}
export const openRaiseIr = (L: LayerApi, id: string, name: string) => L.openModal("Raise information request",
  <TextForm L={L} intro={<>For <strong>{name}</strong>.</>} label="What do you need?" confirm="Raise request" min={5} help="Management responds to information requests. You cannot change the organisation's own records." run={async (v) => { await svc.raiseInformationRequest(id, v.text); return "Information request raised"; }} />);
export const openRespondIr = (L: LayerApi, id: string, rid: string) => { const r = svc.findAudit(id)?.irs.find((x: any) => x.id === rid); L.openModal("Respond to information request",
  <TextForm L={L} intro={r ? <><strong>{r.item}</strong> ({rid}), raised by {r.by}.</> : <strong>{rid}</strong>} label="Response" confirm="Send response" min={5} run={async (v) => { await svc.respondInformationRequest(id, rid, v.text); return "Response sent"; }} />); };
export const openDraftFinding = (L: LayerApi, id: string, name: string) => L.openModal("Draft finding",
  <TextForm L={L} intro={<>For <strong>{name}</strong>.</>} label="Finding" confirm="Save draft" min={10} sevs={svc.FINDING_SEVS} recLabel="Recommendation" help="A draft is not an issue. Management accepts it into an issue or declines it with a reason." run={async (v) => { await svc.draftFinding(id, { title: v.text, sev: v.sev, rec: v.rec }); return "Finding drafted for management"; }} />);
export const openRejectFinding = (L: LayerApi, id: string, fid: string) => { const f = svc.findAudit(id)?.findings.find((x: any) => x.id === fid); L.openModal("Decline finding",
  <TextForm L={L} intro={f ? <><strong>{f.title}</strong> ({fid}), drafted by {f.draftedBy}.</> : <strong>{fid}</strong>} label="Reason" confirm="Decline finding" min={10} run={async (v) => { await svc.rejectFinding(id, fid, v.text); return "Draft finding declined"; }} />); };
/** GAP-024: ends the auditor's access now without completing the engagement. */
export const openRevokeAccess = (L: LayerApi, id: string, auditor: string) => L.openModal("Revoke auditor access",
  <TextForm L={L} intro={<>Ends <strong>{auditor || "the external auditor"}</strong>&rsquo;s access to this engagement now. The engagement is not completed: drafted findings and open requests stay for you to decide, and you can grant access again later.</>} label="Reason for revoking access" confirm="Revoke access" min={10} help="The auditor is told that their access ended. The reason is recorded in the audit log." run={async (v) => { await svc.revokeAuditorAccess(id, v.text); return "Auditor access revoked; the engagement stays open"; }} />);
/** Owner decision 2026-12-06 (item 8): assigns another auditor to the engagement, inside its access window. */
export const openAssignAuditor = (L: LayerApi, id: string, name: string, candidates: { id: string; name: string }[]) => askReason(L, { title: "Assign auditor", label: "", confirm: "Assign auditor",
  select: candidates, selectLabel: "External auditor",
  intro: <p style={{ margin: 0 }}>For <strong>{name}</strong>. The auditor shares the lead&apos;s access window: they see this engagement and what is shared with it, raise information and evidence requests and draft findings. Only the lead closes requests and generates the report.</p>,
  run: async (_t, who) => { await svc.assignAuditor(id, who); return `${candidates.find((c) => c.id === who)?.name ?? "Auditor"} assigned to ${name}`; } });
/** Removes one assigned auditor, with a reason; the lead and the others keep their access. */
export const openRemoveAuditor = (L: LayerApi, id: string, who: string, auditor: string) => L.openModal("Remove auditor",
  <TextForm L={L} intro={<>Ends <strong>{auditor}</strong>&rsquo;s access to this engagement now. The lead and the other assigned auditors keep theirs.</>} label="Reason for removing the auditor" confirm="Remove auditor" min={10} help="The auditor is told that their access ended. The reason is recorded in the audit log." run={async (v) => { await svc.removeAssignedAuditor(id, who, v.text); return `${auditor} removed from the engagement`; }} />);
export const openEndAccess = (L: LayerApi, id: string, needReason: boolean) => L.openModal("Complete & end auditor access",
  <TextForm L={L} label={needReason ? "Reason for closing with open findings or outstanding requests" : "Closing note (optional)"} confirm="Complete engagement" min={needReason ? 10 : 0} help={API_ON ? "Completes the engagement, locks it and ends the auditor's access to it. Recorded in the audit log." : "Completes the engagement, locks it and revokes the external auditor's read access. Recorded in the audit log."} run={async (v) => { await svc.endAuditorAccess(id, v.text); return "Auditor access ended; audit completed"; }} />);
