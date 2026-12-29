import { CardGrid, DonutChart, HBarList, Icon, KpiStrip, KpiTile, LineChart, PairBarChart, Page, Segmented, Table, type Tone, Empty } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { DATA } from "@/lib/data";
import { wsLog } from "@/lib/audit";
import { downloadText } from "@/lib/format";
import { metrics } from "@/lib/metrics";
import { safeFileName } from "@/lib/security";
import { bumpData, useApp, useData } from "@/lib/store";
import { hasRole } from "@/lib/sod";
import { COMPANY_DOMAINS, SCHED_PACKS } from "@/lib/trustData";
import * as svc from "@/features/reports/services/reports";
import { ApprovalsPanel, attempt } from "@/components/kit/sodKit";
import { runPack } from "@/components/kit/TableExport";
import { packOf } from "@/lib/reportPacks";
import { AskPanel } from "@/components/kit/AskPanel";
import { fwAssessed, fwBandLabel, fwReadiness, NOT_ASSESSED, readinessRows } from "@/lib/frameworks";
import { ComplianceBandLegend } from "@/components/kit/ComplianceBand";
import { ConfirmRemoveSchedule, DomainRemoveForm, DomainRequestForm, RemoveScheduleForm, ScheduleForm } from "./ReportLayers";
import { API_ON } from "@/lib/rbac";
import { DEMO_RISE, PERIODS, demoIssueFlow, demoSeries, periodRange, periodTicks, periodVs, setPeriod, usePeriod } from "@/lib/period";

/** The readiness target the charts draw. The compliance status bands are separate (lib/frameworks FW_BANDS: 80% is Largely compliant); the
 *  board's target of 85 is not decided (docs/architecture/SPEC_BOARDS.md 1.3). */
const TARGET = 80;
/** The same tones as the Overview's severity bars (Critical in ink, so no two neighbours look alike). */
const SEV_TONE: Record<string, Tone> = { Critical: "ink", High: "bad", Medium: "warn", Low: "muted" };
/** Framework readiness shows the frameworks furthest from target; the rest are on Frameworks. */
const FW_SHOWN = 8;
/** The figures behind this page, as plain sentences for "Ask about this report" (R36). */
function reportFacts(M: ReturnType<typeof metrics>): string[] {
  const fws = [...DATA.frameworks].map((f) => ({ name: f.name, pct: fwReadiness(f.id), ok: fwAssessed(f.id), audit: f.audit })).sort((a, b) => a.pct - b.pct);
  return [
    `Weighted compliance is ${M.compliance}% across frameworks in scope`,
    ...fws.map((f) => `Framework ${f.name} readiness is ${f.ok ? `${f.pct}% (${fwBandLabel(f.pct)})` : NOT_ASSESSED.toLowerCase()}${f.audit ? `; audit: ${f.audit}` : ""}`),
    `${M.overdueControls} controls failing and ${M.needsEvidence} controls waiting for evidence`,
    `${M.openIssues} open issues`, `${M.openRisks} open risks, ${M.aboveAppetite} above appetite (watch level)`,
    `${M.upcomingAudits} audits not yet complete`, `${M.vendorDue} vendor reviews overdue or in review`,
    `${SCHED_PACKS.length} scheduled report packs and ${DATA.reports.length} stored reports`,
  ];
}

/** The first chart row: Weighted compliance is twice as wide as the two beside it (2 : 1 : 1). The card grid still wraps them below its
 *  narrowest card width, so they stack on a narrow screen as before. */
const WIDE = { flex: "2 1 calc((100% - 2 * var(--grid-gap)) / 2)" } as const;
const NARROW = { flex: "1 1 calc((100% - 2 * var(--grid-gap)) / 4)" } as const;

/** Reports: readiness trend, scheduled packs, stored reports (source REND.reports, lines 3496-3525). */
export default function ReportsModule() {
  useData();
  const L = useLayer();
  const can = hasRole(useApp((s) => s.role), "admin", "owner");
  const why = can ? undefined : "Only admin or owner can schedule or generate reports.";
  /** GAP-092: verified company domains are a Company Admin's, and a different Company Admin approves each one. */
  const canDomains = hasRole(useApp((s) => s.role), "admin");
  const domainsWhy = canDomains ? undefined : "Only a Company Admin can verify or remove a company email domain.";
  const M = metrics();
  // R34: one period for the whole page. The demonstration draws synthetic history ending at today's figure; production has no stored history
  // yet, so it shows today's figures and the charts that need history say so (nothing is invented).
  const period = usePeriod(); const range = periodRange(period); const rise = DEMO_RISE[period];
  const ticksP = periodTicks(period);
  const trend = demoSeries(M.compliance, ticksP.length, rise.compliance);
  const flow = demoIssueFlow(period);
  const closedIn = flow.reduce((a, f) => a + f.closed, 0);
  const fws = readinessRows(DATA.frameworks);
  const anyAssessed = fws.some((f) => f.assessed);
  const open = DATA.issues.filter((i) => i.status !== "Closed");
  const sevs = ["Critical", "High", "Medium", "Low"].map((s) => ({ label: s, value: open.filter((i) => i.sev === s).length, tone: SEV_TONE[s] })).filter((x) => x.value);
  const noHistory = (what: string) => <p className="field help" style={{ margin: 0 }}>{what} The trend for {range} appears here once daily figures have been recorded.</p>;
  const schedule = (initial?: string) => L.openModal("Schedule a report", <ScheduleForm L={L} initial={initial} />);

  const generate = (name: string) => attempt(L, async () => {
    const pack = packOf(name); if (!pack) return;
    const out = await runPack(L, pack, (token) => svc.generateReport(name, token)); if (!out) return;
    // a draft as plain text or CSV (no HTML), file name sanitised
    const ok = downloadText(safeFileName(out.fileName, "report.txt"), out.content, out.type);
    L.toast(ok ? "Generated " + name + (API_ON ? " (draft: review before you share it)" : " (demo)") : "Download not available in this view", ok);
  });
  const anyExternal = SCHED_PACKS.some((p) => p.external);
  const unschedule = (i: number) => SCHED_PACKS[i]?.external && API_ON ? L.openModal("Remove external schedule", <RemoveScheduleForm L={L} i={i} />) : L.openModal("Remove schedule", <ConfirmRemoveSchedule L={L} i={i} run={() => attempt(L, async () => {
    const r = await svc.removeSchedule(i);
    if (!r) return;
    wsLog("report.unscheduled", r.name, "System"); L.toast("Schedule removed"); bumpData();
  })} />);

  return (
    <Page mod="reports" eyebrow={range} acts={<>
      <Segmented label="Period" value={period} options={PERIODS} onChange={setPeriod} />
      <button className="btn btn-primary" data-tour={can ? "reports-new" : undefined} disabled={!can} title={why} onClick={() => schedule()}><Icon name="plus" />New schedule</button>
    </>}>
      <div className="scroll">
        <KpiStrip label={`Figures for ${range}`}>
          <KpiTile label="Weighted compliance" value={anyAssessed ? M.compliance + "%" : "—"} delta={API_ON || !anyAssessed ? undefined : { tone: "good", text: `+${rise.compliance} pt${rise.compliance === 1 ? "" : "s"}` }} caption={`Target ${TARGET}%`} />
          {API_ON ? null : <KpiTile label="Issues closed" value={closedIn} caption={periodVs(period)} />}
          <KpiTile label="Open issues" value={M.openIssues} caption="Not yet closed" />
          <KpiTile label="Controls failing" value={M.overdueControls} caption="Need remediation" />
          <KpiTile label="Scheduled packs" value={SCHED_PACKS.length} caption={`${SCHED_PACKS.filter((p) => p.external).length} sent outside the organisation`} />
          <KpiTile label="Stored reports" value={DATA.reports.length} caption="Generate now, on demand" />
        </KpiStrip>
        <CardGrid cols={3} tour="reports-charts">
          <div className="card" style={WIDE}><div className="c-head"><h2>Weighted compliance</h2><span className="tag" style={{ marginLeft: "auto" }}>{anyAssessed ? `${M.compliance}% now` : "Not assessed"}</span></div>
            <div className="c-body cap-dup">{API_ON ? noHistory(anyAssessed ? `Weighted compliance today is ${M.compliance}%, against a target of ${TARGET}%.` : `Nothing has been assessed yet; the target is ${TARGET}%.`)
              : <LineChart title={`Weighted compliance, ${range}`} data={trend.map((v, i) => ({ label: ticksP[i].label, value: v }))} unit="%" target={TARGET} />}</div></div>
          <div className="card" style={NARROW}><div className="c-head"><h2>Issues closed and opened</h2></div>
            <div className="c-body cap-dup">{API_ON ? noHistory(`${M.openIssues} issue${M.openIssues === 1 ? " is" : "s are"} open today.`)
              : <PairBarChart title={`Issues closed and opened, ${range}`} data={flow.map((f) => ({ label: f.label, a: f.closed, b: f.opened }))} aLabel="Closed" bLabel="Opened" aTone="ok" />}</div></div>
          <div className="card" style={NARROW}><div className="c-head"><h2>Open issues by severity</h2><span className="tag" style={{ marginLeft: "auto" }}>Today</span></div>
            <div className="c-body cap-dup">{sevs.length ? <DonutChart title="Open issues by severity" segments={sevs} center={String(open.length)} centerSub="open" />
              : <Empty compact icon="check" title="No open issues" />}</div></div>
          <div className="card"><div className="c-head"><h2>Framework readiness</h2><span className="tag" style={{ marginLeft: "auto" }}>Today</span></div>
            <div className="c-body">{fws.length ? <HBarList title="Furthest from target first" rows={fws.slice(0, FW_SHOWN)} max={100} unit="%" target={TARGET} legend={anyAssessed ? <ComplianceBandLegend /> : undefined} />
              : <Empty compact icon="frameworks" title="No frameworks are in scope yet" />}
              {fws.length > FW_SHOWN ? <p className="chart-note">{fws.length - FW_SHOWN} more framework{fws.length - FW_SHOWN === 1 ? "" : "s"}, {fws.slice(FW_SHOWN).filter((f) => f.assessed && f.value >= TARGET).length} at or above target. See Frameworks for all.</p> : null}</div></div>
        </CardGrid>
        <ApprovalsPanel prefix="report." title="External distribution and company domains awaiting a different admin" />
        <div><AskPanel title="Ask about this report" facts={reportFacts(M)}
          suggestions={["Which framework is furthest behind?", "What should we fix before the next audit?", "Summarise this for the board"]} /></div>
        <div>
          <div className="card" data-tour="reports-schedules"><div className="c-head"><h2>Scheduled packs</h2><button className="btn btn-ghost sm" style={{ marginLeft: "auto" }} disabled={!can} title={why} onClick={() => schedule()}><Icon name="plus" />Add</button></div>
            <div className="c-body flush scroll" style={{ padding: 0 }}>
              <Table cols={[{ t: "Pack" }, { t: "Recipients" }, ...(anyExternal ? [{ t: "Distribution" }, { t: "Approved by" }] : []), { t: "Frequency" }, { t: "When" }, { t: "Next" }, { t: "" }]}>
                {!SCHED_PACKS.length ? <tr><td colSpan={6} style={{ color: "var(--muted)" }}>No packs are scheduled yet.</td></tr> : null}
                {SCHED_PACKS.map((r, i) => (
                  <tr key={r.id ?? i}>
                    <td><div className="strong">{r.name}</div>
                      {r.held?.length ? <div className="field help" style={{ margin: "4px 0 0", display: "flex", gap: 4, alignItems: "flex-start", color: "var(--bad-ink)" }}><Icon name="alert" /><span>Held: {r.held.join(", ")} {r.held.length === 1 ? "is" : "are"} not on a verified company domain. Not sent until it is scheduled again.</span></div> : null}
                      {svc.scheduleHeldFor(r) ? <div className="field help" style={{ margin: "4px 0 0", display: "flex", gap: 4, alignItems: "flex-start", color: "var(--bad-ink)" }}><Icon name="alert" /><span>Held: {svc.scheduleHeldFor(r)} Not sent until someone who may export its data schedules it again.</span></div> : null}</td>
                    <td style={{ whiteSpace: "normal" }}>{r.recip || <span style={{ color: "var(--muted)" }}>—</span>}</td>
                    {anyExternal ? <><td>{r.external ? "External" : <span style={{ color: "var(--muted)" }}>—</span>}</td><td>{r.external && r.approvedBy ? r.approvedBy : <span style={{ color: "var(--muted)" }}>—</span>}</td></> : null}
                    <td>{r.freq}</td><td>{r.detail || <span style={{ color: "var(--muted)" }}>—</span>}</td>
                    <td style={{ fontSize: "var(--type-caption-size)", whiteSpace: "nowrap" }}>{r.next}</td>
                    <td className="r"><button className="btn btn-ghost sm" disabled={!can} title={why ?? `Remove the schedule for ${r.name}`} onClick={() => unschedule(i)} aria-label={`Remove schedule for ${r.name}`}><Icon name="trash" /></button></td>
                  </tr>
                ))}
              </Table>
            </div></div>
        </div>
        <div className="card" data-tour="reports-domains"><div className="c-head"><h2>Company email domains</h2><button className="btn btn-ghost sm" style={{ marginLeft: "auto" }} disabled={!canDomains} title={domainsWhy} onClick={() => L.openModal("Verify a company email domain", <DomainRequestForm L={L} />)}><Icon name="plus" />Verify a domain</button></div>
          <div className="c-body flush scroll" style={{ padding: 0 }}>
            <p className="field help" style={{ margin: "0 16px 8px" }}>A pack sent only to addresses on these domains, or to groups such as Board, starts at once. Any other recipient needs a different admin&apos;s approval. A Company Admin asks to verify a domain, and a different Company Admin approves it.</p>
            <Table cols={[{ t: "Domain" }, { t: "Requested by" }, { t: "Approved by" }, { t: "" }]}>
              {!COMPANY_DOMAINS.length ? <tr><td colSpan={4} style={{ color: "var(--muted)" }}>No verified domains yet. Until one is verified, every email address counts as outside the company.</td></tr> : null}
              {COMPANY_DOMAINS.map((d) => (
                <tr key={d.domain}><td className="strong">{d.domain}</td><td>{d.requestedBy}</td><td>{d.approvedBy}</td>
                  <td className="r"><button className="btn btn-ghost sm" disabled={!canDomains} title={domainsWhy ?? `Remove ${d.domain}`} aria-label={`Remove ${d.domain}`} onClick={() => L.openModal("Remove company domain", <DomainRemoveForm L={L} domain={d.domain} />)}><Icon name="trash" /></button></td></tr>
              ))}
            </Table>
          </div></div>
        <div className="card" data-tour="reports-stored"><div className="c-head"><h2>Stored reports</h2></div>
          <div className="c-body flush scroll" style={{ padding: 0 }}>
            <Table cols={[{ t: "Report" }, { t: "Category" }, { t: "Cadence" }, { t: "" }]}>
              {DATA.reports.map((r) => { const block = can ? svc.reportBlock(r.name) : null; const off = !can || !!block; const whyNot = why ?? block ?? undefined; return (
                <tr key={r.name}><td style={{ whiteSpace: "normal" }}><div className="strong">{r.name}</div>
                  {block ? <div className="field help" style={{ margin: "4px 0 0", display: "flex", gap: 4, alignItems: "flex-start" }}><Icon name="lock" /><span>{block}</span></div> : null}</td><td>{r.cat}</td><td>{r.updated}</td>
                  <td className="r" style={{ whiteSpace: "nowrap" }}>
                    <button className="btn btn-ghost sm" disabled={off} title={whyNot ?? `Schedule ${r.name}`} aria-label={`Schedule ${r.name}`} onClick={() => schedule(r.name)}><Icon name="calendar" /></button>
                    <button className="btn btn-ghost sm" disabled={off} title={whyNot} aria-label={`Generate now: ${r.name}`} onClick={() => generate(r.name)}><Icon name="reports" /><span className="max-[600px]:hidden">Generate now</span></button>
                  </td></tr>
              ); })}
            </Table>
          </div></div>
      </div>
    </Page>
  );
}
