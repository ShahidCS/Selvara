import { LinkedIncidents } from "@/components/kit/LinkedIncidents";
import type { ReactNode } from "react";
import { Chip, Empty, Icon, IconAction, KpiStrip, KpiTile, Page, StatusChip, Table, SeverityBars, VendorTile, When } from "@/components/ui";
import { useRef, useState } from "react";
import { LOGO_ACCEPT, LOGO_UPLOAD_MAX, makeLogo } from "@/lib/logoImage";
import { UploadHint } from "@/components/kit/UploadHint";
import { addMonths, fmtDay, parseDay } from "@/lib/grcSod";
import { useLayer } from "@/hooks/useLayer";
import { wsLog } from "@/lib/audit";
import { bumpData, useApp, useData } from "@/lib/store";
import { useGo } from "@/lib/route";
import { getApproval } from "@/lib/approvals";
import { sodReason } from "@/lib/sod";
import { MONITORING_ON, personOnly, tierCadence, vFind, vInit, vInitAll, vendorCanAssess, vendorCanManage } from "@/features/vendors/lib/vendors";
import { cancelledEffect, PRESET_LABEL, awaitingText, othersText, peopleText, presetText } from "@/lib/vendorPolicy";
import { CUSTOM_DOMAIN, customText } from "@/lib/vendorQuestions";
import { vendorRules } from "@/services/vendorSettings";
import * as svc from "@/features/vendors/services/vendors";
import { VENDOR_ASSESSOR_GATE, vendorGateRenewing, vendorGateStands } from "@/lib/rulesWs";
import { AwaitingGate } from "./AwaitingGate";
import { WhyNot, attempt } from "@/components/kit/sodKit";
import { openAddCert, openAddFinding, openChangeData, openChangeTier } from "./VendorModals";
import { useSyncExternalStore } from "react";
import { API_ON } from "@/lib/rbac";
import { DATA } from "@/lib/data";
import { SodError } from "@/lib/sod";
import { askReason } from "@/components/kit/ReasonDialog";
import { g4Meta } from "@/services/ws";
import { ChangeContact, PortalAnswers, SendQuestionnaire } from "./PortalQuestionnaire";
import { RecordTabs } from "@/components/kit/ActivityPanel";
import { stampsOf } from "@/services/activity";


/* eslint-disable @typescript-eslint/no-explicit-any */
/** A service answer as a value, or its refusal as an error (for dialogs that show refusals in place). */
const must = async (p: Promise<svc.Res<any>>): Promise<any> => { const r: any = await p; if (r.ok === false) throw new SodError(r.msg); return r; };
export const scoreColor = (s: number) => (s >= 80 ? "var(--ok-ink)" : s >= 70 ? "var(--warn-ink)" : "var(--bad-ink)");
/** The score band in words, with an icon, so the score never rests on colour alone. Higher is better. */
export const ScoreChip = ({ s }: { s: number }) => s >= 80 ? <Chip cls="ok" icon="check">Acceptable</Chip> : s >= 70 ? <Chip cls="warn" icon="clock">Watch</Chip> : <Chip cls="bad" icon="alert">Poor</Chip>;
/** Dates in the app's format ("14 Feb 2027"); anything that is not a date is shown as it is. */
const dayText = (s: unknown) => { const d = parseDay(s); return d ? fmtDay(d) : String(s ?? ""); };
/** After a reassessment the service stores the tier window ("Due in 12 months"): show the date it means, counted from the last reassessment. */
const dueText = (v: any) => {
  const m = /^Due in (\d+) months?$/.exec(String(v.due ?? "")); const last = v.reassessments?.[v.reassessments.length - 1];
  const from = m && last ? parseDay(last.at) : null;
  return from ? fmtDay(addMonths(from, Number(m![1]))) : String(v.due ?? "");
};
const CERT_CHIP: Record<string, [string, string]> = { Valid: ["ok", "check"], Expiring: ["warn", "clock"], Waived: ["warn", "alert"] };
const GATE_CHIP: Record<string, [string, string]> = { Approved: ["ok", "check"], Blocked: ["bad", "x"], Pending: ["warn", "clock"] };
const pendingOf = (ref: unknown) => (ref ? getApproval(String(ref))?.status === "Pending" : false);

/** A third party as a page (`/ws/vendors/:id`): score and gate, certificates, findings, monitoring, applications and reassessment history.
 *  Same service calls as the old drawer. Add certificate, flag finding and change tier stay dialogs; reassess and waiver are form pages. */
export function VendorDetail({ id: given }: { id: string }) {
  useData(); const role = useApp((s) => s.role); const g4 = useSyncExternalStore(g4Meta.subscribe, g4Meta.get, g4Meta.get);
  const L = useLayer(); const go = useGo();
  const back = { href: "/ws/vendors", label: "Third parties" };
  // an incident of the demonstration may name a vendor by its name: vendors get their id only when this module opens
  vInitAll(); const v = vFind(given) ?? (API_ON ? undefined : DATA.vendors.find((x) => x.name === given)); const id: string = v?.id ?? given;
  if (!v) return <Page title="Vendor not found" back={back}><Empty icon="vendors" title="No such vendor">There is no vendor with the ID &ldquo;{id}&rdquo;. It may have been removed, or the link may be wrong.</Empty></Page>;
  vInit(v);
  const can = vendorCanManage(role); const canAssess = vendorCanAssess(role);
  const act = (p: () => Promise<svc.Res<any>>, ok: (r: any) => void) => attempt(L, async () => { const r = await p(); if (r.ok === false) { L.toast(r.msg, false); return; } ok(r); });
  const myQs = g4.vendorQs.filter((q) => q.vendorId === id).slice().reverse();
  const gate = (decision: "Approved" | "Blocked") => decision === "Blocked" ? askReason(L, { title: "Block procurement gate", label: "Reason for blocking", confirm: "Block", danger: true,
    run: async (why) => { const r = await must(svc.setGate(id, "Blocked", why)); wsLog("vendor.gate.blocked", `${r.name}; reason: ${why.trim()}`, "Vendor"); bumpData(); return "Procurement gate blocked"; } }) : act(() => svc.setGate(id, decision), (r) => {
    if (r.pending) { const n = r.people ?? vendorRules.get().criticalPeople; wsLog("vendor.gate.approval_requested", `${r.name} (Critical tier, ${n} people: ${peopleText(n)})`, "Vendor"); L.toast(`Critical tier: ${othersText(n)} must confirm the gate`); bumpData(); return; }
    wsLog("vendor.gate." + decision.toLowerCase(), r.name, "Vendor"); L.toast("Procurement gate " + decision.toLowerCase()); bumpData();
  });
  /* BP-023: back to Pending with a reason; approving it is a separate decision */
  const reopenGate = () => askReason(L, { title: "Reopen the gate", label: "Reason for reopening", confirm: "Reopen the gate",
    intro: <>The gate goes back to Pending and still needs approval. The vendor keeps its certificates, findings and assessments.{v.gateReason ? <> It was blocked because: {v.gateReason}</> : null}</>,
    run: async (why) => { await must(svc.reopenGate(id, why)); bumpData(); return "Procurement gate reopened. It still needs approval."; } });
  const sendQ = () => API_ON ? L.openModal("Send security questionnaire", (close) => <SendQuestionnaire vendorId={id} mail={!!g4.mail} linkDays={g4.linkDays ?? 30} contacts={g4.contacts} close={close} />) : act(() => svc.sendQuestionnaire(id), (r) => { L.toast(`Security questionnaire sent to ${r.name}: ${PRESET_LABEL[r.preset as keyof typeof PRESET_LABEL] ?? ""}`); bumpData(); });
  const gatePend = pendingOf(v.gatePending);
  const gateWhy = !can ? "Read-only: only admin or owner can decide the procurement gate." : gatePend ? awaitingText(getApproval(String(v.gatePending))) : sodReason("you requested or added this vendor, so another admin or owner must approve its gate", personOnly(v.requestedBy), personOnly(v.addedBy))
    || sodReason(VENDOR_ASSESSOR_GATE, ...v.reassessments.map((x: any) => x.recordedBy).filter(Boolean));
  const anyWaiver = v.certs.some((c: any) => c.waiver);
  const manageTitle = can ? undefined : "Only admin or owner can do this";
  const assessTitle = canAssess ? undefined : "Only a risk analyst, admin or owner can do this";
  const openFindings = v.findings.filter((f: any) => f.status !== "Closed").length;
  const head = (title: string, extra?: ReactNode) => <div className="c-head" style={{ flexWrap: "wrap" }}><h2>{title}</h2>{extra}</div>;
  const gateVal = v.gate === "Approved" || v.gate === "Blocked" ? v.gate : "Pending";

  const band: { tone: "ok" | "watch" | "bad"; text: string; icon: string } = v.score >= 80 ? { tone: "ok", text: "Acceptable", icon: "check" } : v.score >= 70 ? { tone: "watch", text: "Watch", icon: "clock" } : { tone: "bad", text: "Poor", icon: "alert" };
  /* a row of the gate card: the value on the left, its action at the right end of the same row */
  const rowDd = { display: "flex", alignItems: "center", gap: "6px 12px", flexWrap: "wrap" } as const;
  const rowEnd = { marginInlineStart: "auto", display: "inline-flex", gap: 6, flexWrap: "wrap", flex: "0 0 auto" } as const;
  const pair = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 22rem), 1fr))", gap: 14, alignItems: "start" } as const;

  return (
    <Page title={v.name} rid={String(v.id)} back={back} acts={<>
      <StatusChip s={v.status} /><AwaitingGate v={v} />
      <IconAction icon="ext" label="Send questionnaire" disabled={!canAssess} title={assessTitle} onClick={sendQ} />
      <IconAction icon="frameworks" label="Change tier" disabled={!can} title={manageTitle} onClick={() => openChangeTier(L, id)} />
      <button className="btn btn-primary" disabled={!canAssess} title={assessTitle} onClick={() => go(`/ws/vendors/${encodeURIComponent(id)}/reassess`)}><Icon name="refresh" />Reassess</button>
    </>}>
      <RecordTabs kind="vendor" id={v.id} stamps={stampsOf("vendor", v, API_ON)}>
      <div className="scroll rec-scroll" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <KpiStrip label="Vendor summary">
              <KpiTile label="Risk score" value={`${v.score}/100`} delta={band} caption="Higher is better" />
              <KpiTile label="Tier" value={String(v.tier)} caption={tierCadence(v.tier).replace(" + continuous monitoring", "")} />
              <KpiTile label="Review due" value={dueText(v)} caption={v.tier === "Critical" && MONITORING_ON ? "Continuous monitoring on" : "Next reassessment"} />
              <KpiTile label="Procurement gate" value={gateVal} caption={API_ON ? undefined : v.tier === "Low" ? "DPA missing" : "DPA on file"} />
            </KpiStrip>

            <div className="card">{head("Risk and procurement gate")}<div className="c-body">
              <dl className="meta-grid lstart" style={{ alignItems: "center" }}><dt>Category</dt><dd>{v.cat}</dd>
                <dt>Customer data</dt><dd style={rowDd}><span style={{ flex: "1 1 16rem", minWidth: 0 }}>{v.data === true ? "Processes customer or personal data" : "Does not process customer data"}{v.data === true && vendorGateStands(v) ? ", listed as a sub-processor on the Trust Center" : ""}{v.dataChangedBy ? ` (changed by ${v.dataChangedBy}, ${v.dataChangedAt})` : ""}</span>
                  <span style={rowEnd}><IconAction sm icon="edit" label="Change" disabled={!can} title={manageTitle} onClick={() => openChangeData(L, id)} /></span></dd>
                <dt>Procurement gate</dt><dd style={rowDd}><Chip cls={GATE_CHIP[gateVal][0]} icon={GATE_CHIP[gateVal][1]}>{gateVal}</Chip>
                  {v.gate === "Approved" ? <span className="t-body-sm" style={{ flex: "1 1 16rem", minWidth: 0, color: "var(--muted)" }}>The gate is already approved. Block it if the vendor should no longer be used.</span> : null}
                  <span style={rowEnd}>
                    {v.gate === "Blocked" ? <button className="btn btn-secondary sm" disabled={!can} title={manageTitle} onClick={reopenGate}><Icon name="refresh" />Reopen the gate</button> : v.gate === "Approved" ? null : <button className="btn btn-secondary sm" disabled={!!gateWhy} aria-describedby={gateWhy ? "vg-why" : undefined} onClick={() => gate("Approved")}><Icon name="check" />{v.tier === "Critical" ? "Request approval" : "Approve gate"}</button>}
                    {v.gate === "Blocked" ? null : <button className="btn btn-secondary sm" disabled={!can} title={manageTitle} onClick={() => gate("Blocked")}><Icon name="x" />Block</button>}
                  </span></dd></dl>
              {v.gate === "Approved" || v.gate === "Blocked" ? null : <WhyNot id="vg-why" text={gateWhy} />}
              {pendingOf(v.tierPending) ? <p className="field help">A tier change is awaiting approval (see Vendor approvals).</p> : null}
              {vendorGateRenewing(v) ? <p className="field help">Raised from {v.gateRenewal.from} to Critical on {dayText(v.gateRenewal.at)} (requested by {v.gateRenewal.requestedBy}, approved by {v.gateRenewal.approvedBy}), so the gate must be approved again{v.tier === "Critical" && !gatePend ? ` by ${vendorRules.get().criticalPeople} people` : ""}. {v.status === "Active" ? "The vendor stays in use meanwhile. " : ""}{v.status === "Active" ? "Blocking the gate or rejecting the approval ends its use." : "Rejecting the approval blocks the gate."}</p> : null}
              {v.gate === "Blocked" && v.gateReason ? <p className="field help">Blocked: {v.gateReason}</p> : null}
              {v.gate === "Blocked" ? <p className="field help">{can ? "Reopen the gate with a reason before it can be approved." : "Read-only: only admin or owner can reopen the procurement gate."}</p> : null}
              {/* a reopening from before an approval is settled: it is not why the gate waits now */}
              {v.gate === "Pending" && v.gateReopened && !vendorGateRenewing(v) ? <p className="field help">Reopened by {v.gateReopened.by}, {dayText(v.gateReopened.at)}: {v.gateReopened.reason}{v.gateReopened.blocked ? `. It had been blocked: ${v.gateReopened.blocked}` : ""}</p> : null}
            </div></div>

            <div className="card">{head("Certificates & attestations", <span style={{ marginLeft: "auto", display: "flex", gap: 6, flexWrap: "wrap" }}>
              <IconAction sm icon="flag" label="Request waiver" disabled={!can} title={manageTitle} onClick={() => go(`/ws/vendors/${encodeURIComponent(id)}/waiver`)} />
              <IconAction sm icon="plus" label="Add certificate" disabled={!can} title={manageTitle} onClick={() => openAddCert(L, id)} /></span>)}
              <div className="c-body flush" style={{ padding: 0 }}>
                {pendingOf(v.waiverPending) ? <p className="field help" style={{ padding: "10px 14px 0" }}>A waiver is awaiting approval by someone other than the requester.</p> : null}
                {v.certs.length ? (
                  <Table label="Certificates" cols={[{ t: "Type" }, { t: "Expires" }, { t: "Status" }, ...(anyWaiver ? [{ t: "Waiver" }, { t: "Waiver approved by" }, { t: "Waiver reason" }] : [])]}>
                    {v.certs.map((c: any, i: number) => <tr key={i}><td className="strong">{c.type}</td><td style={{ whiteSpace: "nowrap" }}>{c.expires}</td><td>{(() => { const [cl, ic] = CERT_CHIP[c.status] || ["bad", "alert"]; return <Chip cls={cl} icon={ic}>{c.status || "Expired"}</Chip>; })()}</td>
                      {anyWaiver ? <><td className="num">{c.waiver?.approvalId || <span style={{ color: "var(--muted)" }}>—</span>}</td><td>{c.waiver?.approvedBy || <span style={{ color: "var(--muted)" }}>—</span>}</td><td style={{ whiteSpace: "normal", minWidth: 200 }}>{c.waiver?.reason || <span style={{ color: "var(--muted)" }}>—</span>}</td></> : null}</tr>)}
                  </Table>
                ) : <Empty icon="evidence" title="No certificates">No certificates are on file for this vendor.</Empty>}
              </div></div>

            {API_ON ? (
              <div className="card">{head("Security questionnaire")}<div className="c-body">
                <p className="field help" style={{ margin: "0 0 6px" }}>The next questionnaire: {presetText(v.tier)}. One already sent keeps its questions.</p>
                {!myQs.length ? <p className="field help" style={{ margin: 0 }}>{"No questionnaire sent yet. Use Send questionnaire to ask the vendor's contact."}</p> : null}
                {myQs.map((q) => (
                  <div key={q.id} style={{ borderTop: "1px solid var(--line)", padding: "10px 0" }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <span className="strong num">{q.id}</span><StatusChip s={q.status === "Submitted" ? "Complete" : q.status === "Reopened" ? "Review" : q.status === "Cancelled" ? "Cancelled" : "Pending"} />
                      <span className="sub">to {q.contact}, sent <When at={q.at} /> by {q.sentBy}{q.submittedAt ? <>, submitted <When at={q.submittedAt} /></> : ""}; {PRESET_LABEL[q.preset ?? "short"]}{customText(q.custom ?? 0)}{q.tier ? `, ${q.tier} tier` : ""}</span>
                      {q.status === "Submitted" && can && !q.portal ? <button className="btn btn-ghost sm" style={{ marginLeft: "auto" }} onClick={() => askReason(L, { title: "Ask for clarification", label: "What needs clarifying?", max: 500, confirm: "Reopen",
                        run: async (note) => { await svc.reopenVendorQuestionnaire(q.id, note); return "Questionnaire reopened for clarification"; } })}><Icon name="refresh" />Reopen</button> : null}
                      {(q.status === "Sent" || q.status === "Reopened") && can ? <span style={{ marginLeft: "auto", display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button className="btn btn-ghost sm" aria-label={`Change the contact of ${q.id}`} onClick={() => L.openModal("Change contact", (close) => <ChangeContact q={q} mail={!!g4.mail} contacts={g4.contacts} close={close} />)}><Icon name="user" />Change contact</button>
                        <button className="btn btn-ghost sm" aria-label={`Cancel ${q.id}`} onClick={() => askReason(L, { title: "Cancel questionnaire", label: "Why cancel it?", max: 300, confirm: "Cancel questionnaire", danger: true,
                          intro: <>{q.id} stays on record, marked Cancelled with your reason. {cancelledEffect(!!q.portal, !!g4.mail)} You can then send another.</>,
                          run: async (why) => { await svc.cancelVendorQuestionnaire(q.id, why); return `${q.id} cancelled. You can send another questionnaire.`; } })}><Icon name="x" />Cancel questionnaire</button>
                      </span> : null}
                    </div>
                    {q.note && q.status === "Reopened" ? <p className="field help">Clarification asked: {q.note}</p> : null}
                    {q.status === "Cancelled" ? <p className="field help">Cancelled by {q.cancelledBy}{q.cancelledAt ? <>, <When at={q.cancelledAt} /></> : null}: {q.cancelReason}</p> : null}
                    {q.portal ? <PortalAnswers q={q} can={can} canAssess={canAssess} /> : q.status !== "Sent" && q.status !== "Cancelled" ? <dl className="meta-grid" style={{ marginTop: 8 }}>{q.questions.flatMap((x, i) => [<dt key={"q" + i}>{x.q}</dt>, <dd key={"a" + i}>{q.answers[i] || "—"}</dd>])}</dl> : null}
                  </div>
                ))}
              </div></div>
            ) : (
              <div className="card">{head("Security questionnaire")}<div className="c-body">
                <p className="field help" style={{ margin: "0 0 6px" }}>The next questionnaire: {presetText(v.tier)}. One already sent keeps its questions.</p>
                {!(v.questionnaires ?? []).length ? <p className="field help" style={{ margin: 0 }}>No questionnaire sent yet.</p> : null}
                {(v.questionnaires ?? []).slice().reverse().map((q: svc.DemoVendorQ) => (
                  <div key={q.id} style={{ borderTop: "1px solid var(--line)", padding: "8px 0", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <span className="strong num">{q.id}</span><StatusChip s="Sent" />
                    <span className="sub">sent <When at={q.at} /> by {q.sentBy}; {PRESET_LABEL[q.preset]}{customText(q.questions.filter((x) => x.domain === CUSTOM_DOMAIN).length)}, {q.tier} tier</span>
                  </div>
                ))}
              </div></div>
            )}

            <div className="card">{head("Findings", <><span className="sub">{openFindings} open</span><span style={{ marginLeft: "auto" }}><IconAction sm icon="plus" label="Flag finding" disabled={!canAssess} title={assessTitle} onClick={() => openAddFinding(L, id)} /></span></>)}
              <div className="c-body flush" style={{ padding: 0 }}>
                {v.findings.length ? (
                  <Table label="Findings" cols={[{ t: "ID" }, { t: "Finding" }, { t: "Severity" }, { t: "Status" }, { t: "" }]}>
                    {v.findings.map((f: any, fi: number) => (
                      <tr key={fi}><td className="strong num">{f.id}</td><td>{f.title}</td><td><SeverityBars level={f.sev} /></td><td><StatusChip s={f.status} /></td>
                        <td className="r">{f.status !== "Closed" ? <button className="btn btn-ghost sm" disabled={!can} title={manageTitle} aria-label={`Close finding ${f.id}`} onClick={() => API_ON ? askReason(L, { title: "Close finding", label: "How was it resolved?", confirm: "Close finding", intro: <><strong>{f.title}</strong> ({f.id}), {String(f.sev).toLowerCase()} severity.</>, run: async (why) => { await must(svc.closeFinding(id, fi, why)); return "Finding closed"; } })
                          : act(() => svc.closeFinding(id, fi), (r) => { wsLog("vendor.finding.closed", r.title, "Vendor"); L.toast("Finding closed"); bumpData(); })}><Icon name="check" />Close</button> : null}</td></tr>
                    ))}
                  </Table>
                ) : <Empty icon="check" title="No findings">No open findings for this vendor.</Empty>}
              </div></div>

            <div style={pair}>
              <div className="card">{head("Continuous monitoring")}<div className="c-body flush" style={{ padding: 0 }}>
                {v.monitoring.length ? (
                  <Table label="Continuous monitoring" cols={[{ t: "Signal" }, { t: "When" }, { t: "Status" }]}>
                    {v.monitoring.map((a: any, i: number) => <tr key={i}><td className="strong">{a.signal}</td><td style={{ whiteSpace: "nowrap" }}>{a.at}</td><td>{a.level === "Review" ? <Chip cls="warn" icon="alert">Review</Chip> : <Chip cls="neutral" icon="dot">Info</Chip>}</td></tr>)}
                  </Table>
                ) : (MONITORING_ON ? <Empty compact icon="vendors" title="No monitoring signals">Continuous monitoring is enabled for Critical-tier vendors.</Empty>
                  : <Empty compact icon="vendors" title="Not available yet">Selvara does not collect monitoring signals for vendors yet. Review Critical-tier vendors at least once a year.</Empty>)}
              </div></div>
              <div className="card">{head("Discovered applications")}<div className="c-body flush" style={{ padding: 0 }}>
                {v.apps.length ? (
                  <Table label="Discovered applications" cols={[{ t: "App" }, { t: "Users" }, { t: "Status" }]}>
                    {v.apps.map((a: any, i: number) => <tr key={i}><td className="strong">{a.name}</td><td className="num">{a.users}</td><td>{a.sanctioned ? <Chip cls="ok" icon="check">Sanctioned</Chip> : <Chip cls="warn" icon="alert">Shadow IT</Chip>}</td></tr>)}
                  </Table>
                ) : <Empty compact icon="vendors" title="No applications discovered yet">Discovery arrives with the integrations.</Empty>}
              </div></div>
            </div>
            {v.reassessments.length ? (
              <div className="card">{head("Reassessment history")}<div className="c-body flush" style={{ padding: 0 }}>
                <Table label="Reassessment history" cols={[{ t: "Date" }, { t: "By" }, { t: "Score" }, { t: "Outcome" }]}>
                  {v.reassessments.slice().reverse().map((a: any, i: number) => <tr key={i}><td style={{ whiteSpace: "nowrap" }}>{dayText(a.at)}</td><td>{a.by}</td><td className="num">{a.score}/100</td><td>{a.outcome}</td></tr>)}
                </Table>
              </div></div>
            ) : null}
            <LinkedIncidents kind="vendor" id={String(v.id ?? id)} name={String(v.name)} />
            <VendorLogo id={id} name={String(v.name)} logo={v.logo} can={can} />
      </div>
      </RecordTabs>
    </Page>
  );
}

/** R14: the vendor's logo, shown in lists and on this page; a letter tile until one is added. The image is redrawn as a small PNG before it is kept. */
function VendorLogo({ id, name, logo, can }: { id: string; name: string; logo?: string | null; can: boolean }) {
  const L = useLayer(); const input = useRef<HTMLInputElement>(null); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const save = async (next: string | null) => {
    setBusy(true); setErr("");
    try { const r = await svc.setVendorLogo(id, next); if (r.ok === false) { setErr(r.msg); return; } L.toast(next ? "Logo updated" : "Logo removed"); bumpData(); }
    catch (e) { setErr(e instanceof Error && e.message ? e.message : "The logo could not be saved."); }
    finally { setBusy(false); if (input.current) input.current.value = ""; }
  };
  const pick = async (f?: File) => { if (!f) return; try { await save(await makeLogo(f)); } catch (e) { setErr(e instanceof Error ? e.message : "The image could not be read."); } };
  return (
    <div className="card"><div className="c-head"><h2>Logo</h2></div><div className="c-body" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
      <VendorTile name={name} logo={logo} size={56} />
      <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
        <span className="cell-sub">{logo ? "Shown in lists and on this page." : "A letter tile is shown until you add a logo."}</span>
        {can ? <div className="btngrp">
          <input ref={input} type="file" className="vh" accept={LOGO_ACCEPT} tabIndex={-1} aria-hidden="true" onChange={(e) => void pick(e.target.files?.[0])} />
          <IconAction sm icon="upload" label={logo ? "Change logo" : "Add logo"} disabled={busy} onClick={() => input.current?.click()} />
          {logo ? <button className="btn btn-ghost sm" disabled={busy} onClick={() => void save(null)}><Icon name="trash" />Remove</button> : null}
        </div> : null}
        {can ? <UploadHint surface="logo" maxBytes={LOGO_UPLOAD_MAX} compact note="Stored as a 128-pixel PNG, without metadata." /> : null}
        {err ? <p className="advisory" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{err}</span></p> : null}
      </div>
    </div></div>
  );
}
