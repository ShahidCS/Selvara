import { greetingFor, postureEyebrow } from "@/lib/greeting";
import { CardGrid, HBarList, Icon, KpiStrip, KpiTile, LineChart, Page, Segmented, StatusChip, activate, type Desirability, Empty, ExportMenu, IconAction } from "@/components/ui";
import { DEMO_RISE, PERIODS, demoSeries, periodRange, periodTicks, setPeriod, usePeriod } from "@/lib/period";
import { FocusCard } from "./FocusCard";
import { ComplianceCalendar } from "./ComplianceCalendar";
import { PostureBrief } from "./PostureBrief";
import { AuditorOverview } from "./AuditorOverview";
import { MyQueue } from "./MyQueue";
import { baseRole } from "@/lib/sod";
import { DATA } from "@/lib/data";
import { appStore, useData } from "@/lib/store";
import { fwAssessed, readinessRows } from "@/lib/frameworks";
import { ComplianceBandLegend } from "@/components/kit/ComplianceBand";
import { metrics, openAudits, overdueIssues as listOverdueIssues, overdueVendors as listOverdueVendors } from "@/lib/metrics";
import { getMe } from "@/lib/audit";
import { BOARD_PACK } from "@/lib/reportPacks";
import { attempt } from "@/components/kit/sodKit";
import { runPack } from "@/components/kit/TableExport";
import { useGo } from "@/lib/route";
import { useLayer } from "@/hooks/useLayer";
import { COV_CATS, COV_FW, covCell, applyBoardPack, boardPackHTML, exportedBoardPack } from "@/features/overview/lib/boardPack";
import { downloadText } from "@/lib/format";
import { useRoute } from "@/lib/route";
import { useApp } from "@/lib/store";
import { API_ON, modAllowed, roleOf } from "@/lib/rbac";
import { tierWeight } from "@/lib/vendorPolicy"; // spec board 6.G3 tier weights: Critical and High overdue reviews are high severity

const tile = (tone: Desirability, text: string) => ({ tone, text });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The line under the greeting. The figures are company-wide; a role that cannot open Controls and Issues is not told they need its attention. */
const postureLine = (failing: number, open: number, mine: boolean) => mine
  ? `${plural(failing, "control")} failing and ${plural(open, "open issue")} need your attention.`
  : `Your company has ${plural(failing, "failing control")} and ${plural(open, "open issue")}.`;

/** The framework label column stays in view while the category columns scroll sideways on a narrow screen. */
const STICKY = { position: "sticky", left: 0, zIndex: 1, background: "var(--surface)" } as const;

function CoverageHeatmap() {
  return (
    <div className="covwrap" role="group" tabIndex={0} aria-label="Control coverage, implemented percent by framework and category">
      <div className="covgrid">
        <div className="covrow covhead"><div className="covlbl" style={STICKY} />{COV_CATS.map((c) => <div key={c[0]} className="covh">{c[0]}</div>)}</div>
        {COV_FW.map(([fid, fname]) => (
          <div key={fid} className="covrow">
            <div className="covlbl" style={STICKY} title={fname}>{fname}</div>
            {COV_CATS.map(([cn, cats]) => {
              const r = covCell(fid, cats);
              if (!r) return <div key={cn} className="covcell" style={{ background: "var(--surface-2)", color: "var(--faint)", borderColor: "var(--line)" }} title={`${fname} · ${cn}: no mapped controls`}>—</div>;
              return (
                <div key={cn} className="covcell" style={{ background: `color-mix(in srgb,var(--accent) ${Math.round(8 + r.pct * 0.27)}%,var(--surface))`, color: "var(--ink)", borderColor: "color-mix(in srgb,var(--accent) 24%,var(--surface))" }}
                  title={`${fname} · ${cn}: ${r.pass} of ${r.n} controls implemented`}>{r.pct}%</div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
export { CoverageHeatmap };

/** An external auditor sees their engagements, never the company's posture (the server sends them no figures). */
export default function OverviewModule() {
  const role = useApp((s) => s.role);
  return baseRole(role) === "auditor" ? <AuditorOverview /> : <PostureOverview />;
}

function PostureOverview() {
  useData(); const role = useApp((s) => s.role); useRoute();
  const go = useGo(); const L = useLayer();
  /* production: the detail of a module the role cannot open is never shown (the server sends its figures only) */
  const can = (m: string) => modAllowed(role, "ws", m);
  /* phase 2c (role journeys, section 8): a Process Owner's and a Risk Analyst's home leads with their own queue; an admin's with the posture */
  const queueFirst = ["owner", "analyst"].includes(baseRole(role)) && can("work");
  const live = (d: ReturnType<typeof tile>) => (API_ON ? undefined : d); // the demonstration's month-on-month texts are not real history
  const M = metrics();
  const fwRank = readinessRows(DATA.frameworks, 8);
  const anyAssessed = DATA.frameworks.some((f) => fwAssessed(f.id));
  const sev: Record<string, number> = { High: DATA.issues.filter((i) => i.sev === "High").length, Medium: DATA.issues.filter((i) => i.sev === "Medium").length, Low: DATA.issues.filter((i) => i.sev === "Low").length };
  const sevMax = Math.max(1, ...Object.values(sev));
  // R34: the trend follows the period chosen here or on Reports (demonstration history only; production has none stored yet)
  const per = usePeriod(); const rise = DEMO_RISE[per]; const tk = periodTicks(per);
  const openTrend = demoSeries(M.openRisks, tk.length, -rise.risks, 0, 999);
  /* Only items whose module the role can open are listed, in both modes; each opens its own record. */
  const overdueIssues = listOverdueIssues();
  const overdueVendors = listOverdueVendors();
  const attn: { id: string; title: string; sev: string; owner: string; path: string }[] = (can("issues") ? overdueIssues : []).map((i) => ({ id: i.id, title: i.title, sev: i.sev, owner: i.owner, path: `/ws/issues/${encodeURIComponent(i.id)}` })).concat(
    (can("vendors") ? overdueVendors : []).map((v) => ({ id: v.name, title: v.cat + " vendor review overdue", sev: tierWeight(v.tier) >= 3 ? "High" : "Medium", owner: "Vendor", path: v.id ? `/ws/vendors/${encodeURIComponent(v.id)}` : "/ws/vendors" })));
  const hiddenOverdue = [!can("issues") && overdueIssues.length ? `${overdueIssues.length} overdue issue${overdueIssues.length === 1 ? "" : "s"}. Your role does not open Issues.` : "",
    !can("vendors") && overdueVendors.length ? `${overdueVendors.length} overdue vendor review${overdueVendors.length === 1 ? "" : "s"}. Your role does not open Third parties.` : ""].filter(Boolean);
  const audits = openAudits();

  const exportBoardPack = () => attempt(L, async () => {
    const items = await runPack(L, BOARD_PACK, exportedBoardPack); if (!items) return;
    let w: Window | null = null;
    try {
      // The tab inherits the site's CSP (blob: address): its markup has no inline style or script; the app styles it once loaded.
      const url = URL.createObjectURL(new Blob([boardPackHTML("tab", items)], { type: "text/html;charset=utf-8" }));
      w = window.open(url, "_blank");
      if (w) {
        w.opener = null; // detach (the "noopener" feature would make window.open return null)
        const tab = w; let tries = 0;
        const apply = () => { if (applyBoardPack(tab) || ++tries > 100 || tab.closed) return; setTimeout(apply, 50); };
        apply();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch { /* fall through to download */ }
    if (w) { L.toast("Board pack ready — use Print / Save as PDF"); return; }
    if (!downloadText("Selvara-Board-Pack.html", boardPackHTML("file", items), "text/html;charset=utf-8")) { L.toast("Download not available in this view", false); return; }
    L.toast("Board pack downloaded — open it, then Print / Save as PDF");
  });

  // R6: a personal greeting, with the date (in the person's time zone) and what the page shows above it
  const now = new Date(); const hr = now.getHours();
  const first = (roleOf(appStore.get().role).person || "").split(/\s+/)[0];
  const greeting = `${greetingFor(hr)}${first ? `, ${first}` : ""}`;
  return (
    <Page subShown eyebrow={postureEyebrow(now)} title={greeting} sub={postureLine(M.overdueControls, M.openIssues, can("controls") && can("issues"))} acts={<>
      <ExportMenu of="board pack" tour="overview-boardpack" items={[{ label: "Export board pack", run: exportBoardPack }]} />
      {can("reports") ? <IconAction icon="reports" label="Reports" onClick={() => go("/ws/reports")} /> : null}
      {can("work") ? <button className="btn btn-primary" data-tour="overview-work" onClick={() => go("/ws/work")}><Icon name="work" />Open my work</button> : null}
    </>}>
      <div className="scroll" style={{ flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column", gap: 14 }}>
      {queueFirst ? <MyQueue /> : null}
      <KpiStrip label="Posture summary">
        <KpiTile label="Weighted compliance" value={anyAssessed ? M.compliance + "%" : "—"} delta={live(tile("good", `+${rise.compliance} pt${rise.compliance === 1 ? "" : "s"}`))} caption={anyAssessed ? "Across frameworks in scope" : "Not assessed yet"} />
        <KpiTile label="Open risks" value={M.openRisks} delta={live(rise.risks ? tile("good", `${rise.risks} fewer`) : tile("flat", "No change"))} caption={`${M.aboveAppetite} above appetite (watch level)`} />
        <KpiTile label="Controls failing" value={M.overdueControls} delta={live(tile("bad", "1 more this week"))} caption="Need remediation" />
        <KpiTile label="Open issues" value={M.openIssues} delta={live(tile("flat", "No change"))} caption="Not yet closed" />
        <KpiTile label="Upcoming audits" value={M.upcomingAudits} caption={M.nextAuditDays === null ? "Not yet complete" : `Not yet complete · next ${M.nextAuditDays === 0 ? "today" : `in ${plural(M.nextAuditDays, "day")}`}`} />
        <KpiTile label="Vendor reviews due" value={M.vendorDue} delta={M.vendorOverdue ? tile("bad", `${M.vendorOverdue} overdue`) : undefined} caption="Third-party reassessments" />
      </KpiStrip>
      <FocusCard can={can} />
      <PostureBrief can={can} />
      {/* B2-3: not capped. A capped body hid "Audits in motion" and the Low severity row in an inner scroll with no cue (a scroll trap on phones) */}
      <CardGrid cols={3} tour="overview-panels">
        <div className="card">
          <div className="c-head"><h2>Risk posture</h2>{can("risk") ? <div className="r"><button className="btn btn-ghost sm" onClick={() => go("/ws/risk")}>Risk register</button></div> : null}</div>
          <div className="c-body scroll">
            <div className="c-toolbar"><Segmented label="Trend period" value={per} options={PERIODS} onChange={setPeriod} /></div>
            {API_ON ? <p className="field help" style={{ margin: 0 }}>{M.openRisks} open risk{M.openRisks === 1 ? "" : "s"}, {M.aboveAppetite} above the risk appetite (watch level). The trend for {periodRange(per)} appears here once daily figures have been recorded.</p>
              : <LineChart title={`Open risks, ${periodRange(per)}`} data={openTrend.map((v, i) => ({ label: tk[i].label, value: v }))} unit="" />}
            <div className="hr" />
            <HBarList title="Open issues by severity" rows={([["High", "bad"], ["Medium", "warn"], ["Low", "muted"]] as const).map(([s, tone]) => ({ label: s, value: sev[s], tone }))} max={sevMax} />
          </div>
        </div>
        <div className="card">
          <div className="c-head"><h2>Framework readiness</h2>{can("frameworks") ? <div className="r"><button className="btn btn-ghost sm" onClick={() => go("/ws/frameworks")}>View all</button></div> : null}</div>
          <div className="c-body scroll">
            <HBarList title="Lowest readiness first" rows={fwRank} max={100} legend={fwRank.some((r) => r.assessed) ? <ComplianceBandLegend /> : undefined} />
          </div>
        </div>
        <div className="card" data-tour="overview-attention">
          <div className="c-head"><h2>Needs attention</h2>{can("issues") ? <div className="r"><button className="btn btn-ghost sm" onClick={() => go("/ws/issues")}>All issues</button></div> : null}</div>
          <div className="c-body scroll flush" style={{ padding: "6px 14px" }}>
            <div className="sectitle" style={{ marginTop: 8 }}>Overdue</div>
            <div className="feed">
              {!attn.length && !hiddenOverdue.length ? <Empty compact icon="check" title="Nothing is overdue" /> : null}
              {hiddenOverdue.map((t) => <p key={t} className="field help" style={{ margin: "4px 0 8px" }}>{t}</p>)}
              {attn.map((a) => (
                <div key={a.path + a.id} className="feed-item clickable" {...activate(() => go(a.path))}>
                  <span className="dot" style={{ marginTop: 5, background: a.sev === "High" ? "var(--bad-ink)" : "var(--warn-ink)" }} />
                  <div className="fi"><div className="ft" style={{ WebkitLineClamp: 3 }}>{a.title}</div>
                    <div className="fm" style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", marginTop: 4 }}><StatusChip s="Overdue" /><span>{a.id}, {a.sev} severity, {a.owner}</span></div></div>
                </div>
              ))}
            </div>
            <div className="sectitle">Audits in motion</div>
            <div className="feed">
              {!audits.length ? <Empty compact icon="audits" title="No audits in progress" /> : null}
              {!can("audits") && audits.length ? <p className="field help" style={{ margin: "4px 0 8px" }}>{audits.length} audit{audits.length === 1 ? "" : "s"} in progress. Your role does not open Audits.</p> : null}
              {(!can("audits") ? [] : audits).map((a) => (
                <div key={a.id || a.name} className="feed-item clickable" {...activate(() => go(a.id ? `/ws/audits/${encodeURIComponent(a.id)}` : "/ws/audits"))}>
                  <span className="dot" style={{ marginTop: 5, background: "var(--accent)" }} />
                  <div className="fi"><div className="ft" title={a.name}>{a.name}</div><div className="fm">{a.auditor}, {a.period}</div></div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </CardGrid>
      <ComplianceCalendar can={can} />
      <div className="card" data-tour="overview-coverage" style={{ flex: "0 0 auto" }}>
        <div className="c-head"><h2>Control coverage</h2><div className="r" style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>Implemented %, framework × category</div></div>
        <div className="c-body">
          <CoverageHeatmap />
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center", marginTop: 12, fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>
            <span>Each cell: controls passing ÷ controls mapped to that framework in that category. &quot;—&quot; means no mapped controls.</span>
            <span style={{ display: "flex", gap: 10, marginLeft: "auto", alignItems: "center" }}>
              <span style={{ display: "inline-flex", gap: 5, alignItems: "center" }}><span style={{ width: 12, height: 12, borderRadius: 3, background: "color-mix(in srgb,var(--accent) 12%,var(--surface))", border: "1px solid color-mix(in srgb,var(--accent) 24%,var(--surface))" }} />lower</span>
              <span style={{ display: "inline-flex", gap: 5, alignItems: "center" }}><span style={{ width: 12, height: 12, borderRadius: 3, background: "color-mix(in srgb,var(--accent) 35%,var(--surface))", border: "1px solid color-mix(in srgb,var(--accent) 24%,var(--surface))" }} />higher</span>
            </span>
          </div>
        </div>
      </div>
      </div>
    </Page>
  );
}
void getMe;
