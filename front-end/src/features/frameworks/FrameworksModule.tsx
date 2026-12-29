import { Chip, DataTable, Icon, KpiStrip, KpiTile, Page, type DTColumn, RowActions } from "@/components/ui";
import { DATA, FRAMEWORK_REQS } from "@/lib/data";
import { setModState, useApp, useData } from "@/lib/store";
import { useFwEdits, REQ_PAGE, fwAssessed, fwBand, fwBandOf, fwCanAdmin, fwReadiness, fwScopeIn, fwScore, fwSnoozed, NOT_ASSESSED } from "@/lib/frameworks";
import { useGo, useRoute } from "@/lib/route";
import { uiMessage } from "@/lib/grcSod";
import { useSyncExternalStore } from "react";
import { useLayer } from "@/hooks/useLayer";
import * as fw from "./services/frameworks";
import { FwDetail } from "./FwDetail";
import { FwAdd } from "./FwAdd";
import { FwSegsBar } from "./FwSegsBar";
import { scoped } from "@/services/audits";
import { useTableExport } from "@/components/kit/TableExport";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Fw = any;
const KINDS = ["Standard", "Framework", "Regulation"];
/* Ported as-is: Standard=0 is falsy, so `|| 3` sorts Standards last (Frameworks, Regulations, Standards). See checklist open question. */
const KORD: Record<string, number> = { Standard: 0, Framework: 1, Regulation: 2 };
const pctOf = (f: Fw) => { const sc = fwScore(f.id); return sc ? sc.pct : f.pct; };

/* The register never scrolls sideways: one line per framework, and the columns the window has no room for start hidden (they stay in the
   Columns menu). What is hidden first is what the page already says elsewhere: Region (its filter), Status (the Snoozed figure), Scope (the
   "in scope" figure), then Type (the tabs). The widths are the window's, with the navigation open; 0 shows every column. */
const ROOM = [1620, 1532, 1434, 1324];
const roomLevel = () => ROOM.filter((w) => window.innerWidth < w).length;
const onResize = (cb: () => void) => { window.addEventListener("resize", cb); return () => window.removeEventListener("resize", cb); };
/** How many of the four optional columns start hidden at this window width (0 to 4). */
const useRoomLevel = () => useSyncExternalStore(onResize, roomLevel, () => ROOM.length);

/** `/ws/frameworks` is the library register; `/new` and `/:id` are pages. */
export default function FrameworksModule() {
  const { param } = useRoute();
  if (param === "new") return <FwAddPage />;
  if (param) return <FwDetail key={param} fwId={param} />;
  return <FrameworksList />;
}

/** Opening a framework starts its requirement view from the top (filters, search, group and paging are kept per session otherwise). */
function resetReqView() {
  setModState("fw.reqf", "all"); setModState("fw.rq", ""); setModState("fw.grp", null); setModState("fw.limit", REQ_PAGE); setModState("fw.open", {});
}

function FwAddPage() {
  useApp((s) => s.role);
  const go = useGo();
  return (
    <Page title="Add a regulation, standard or guideline" back={{ href: "/ws/frameworks", label: "Frameworks" }}>
      {/* only who may add one gets the form (the service refuses anyone else); a typed or bookmarked address says why instead */}
      <div className="scroll rec-scroll">{fwCanAdmin() ? <FwAdd onAdded={(id) => { resetReqView(); go(`/ws/frameworks/${encodeURIComponent(id)}`); }} />
        : <p className="banner info" role="note"><Icon name="eye" />Only a company admin or control owner can add a framework. Your role can view the library.</p>}</div>
    </Page>
  );
}

function FrameworksList() {
  useData(); useFwEdits(); useApp((s) => s.role);
  const go = useGo();
  const admin = fwCanAdmin(); const tight = useRoomLevel();
  const open = (id: string) => { resetReqView(); go(`/ws/frameworks/${encodeURIComponent(id)}`); };
  const L = useLayer();
  // phase 3c-1: the server builds the file from the frameworks list (and the controls the person sees, for readiness); the demonstration from these rows
  const exportFw = useTableExport("frameworks", { prep: (rows) => rows.map((f: Fw) => ({ id: f.id, name: f.name, title: f.title || "", kind: f.kind, region: f.region || "", publisher: f.publisher || "", version: f.version || "",
    reqs: FRAMEWORK_REQS[f.id]?.r.length ?? 0, ready: FRAMEWORK_REQS[f.id] ? (fwAssessed(f.id) ? `${fwReadiness(f.id)}%` : NOT_ASSESSED) : "", scope: fwScopeIn(f.id) ? "In scope" : "Out of scope",
    state: fwSnoozed(f.id) ? "Snoozed" : "Active", audit: f.audit || "Not scheduled" })) });
  const run = (p: Promise<unknown>, done?: () => void) => { p.then(() => done?.()).catch((e) => L.toast(uiMessage(e), false)); };
  /* Each change says what happened and offers Undo (the same toggle again), since it changes the readiness and gap figures at once. */
  const toggleSnooze = (f: Fw, undo = false) => { if (!fwCanAdmin()) return; const was = fwSnoozed(f.id);
    run(fw.toggleSnooze(f.id), undo ? undefined : () => L.toast(`${f.name} ${was ? "resumed" : "snoozed"}`, true, { action: { label: "Undo", run: () => toggleSnooze(f, true) } })); };
  const toggleScope = (f: Fw, undo = false) => { if (!fwCanAdmin()) return; const was = fwScopeIn(f.id);
    run(fw.toggleScope(f.id), undo ? undefined : () => L.toast(`${f.name} ${was ? "taken out of scope" : "brought into scope"}`, true, { action: { label: "Undo", run: () => toggleScope(f, true) } })); };

  const frameworks: Fw[] = scoped("frameworks", DATA.frameworks); // an external auditor: their engagements' frameworks only
  const rows: Fw[] = [...frameworks].sort((a, b) => (KORD[a.kind] || 3) - (KORD[b.kind] || 3) || (a.name < b.name ? -1 : 1));
  const regions = Array.from(new Set(frameworks.map((f) => f.region).filter(Boolean))).sort() as string[];
  const inScope = frameworks.filter((f) => fwScopeIn(f.id));
  const assessed = inScope.filter((f) => fwAssessed(f.id));
  const avg = assessed.length ? Math.round(assessed.reduce((a, f) => a + fwReadiness(f.id), 0) / assessed.length) : null;
  const gaps = inScope.reduce((a, f) => { const sc = fwScore(f.id); return a + (sc ? sc.cnt["Not met"] + sc.cnt["Not assessed"] : f.gaps || 0); }, 0);
  const snoozed = frameworks.filter((f) => fwSnoozed(f.id)).length;

  /* One line per framework: the full name, publisher, version and counts of requirements and mapped controls are on the framework's own page. */
  const cnt = (f: Fw, k: string): number | null => { const sc = fwScore(f.id); return sc ? sc.cnt[k] : null; };
  const numCol = (key: string, header: string, k: string, width: number): DTColumn<Fw> => ({ key, header, width, align: "end", nowrap: true, value: (f) => cnt(f, k) ?? -1,
    render: (f) => { const n = cnt(f, k); return n === null ? <span className="num" title="No requirement catalogue" aria-label="No requirement catalogue" style={{ color: "var(--muted)" }}>—</span> : <span className="num">{n}</span>; } });
  const cols: DTColumn<Fw>[] = [
    { key: "name", header: "Name", width: 200, grow: true, value: (f) => f.name, locked: true, render: (f) => (
      <span style={{ display: "flex", gap: 6, alignItems: "center", minWidth: 0 }}><span className="strong" style={{ flex: "0 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{f.name}</span>
        {/* the earlier-edition marker is an icon here (the row is one line); the framework's page says it in full */}
        {f.reqEdition ? <span title={`Earlier edition: requirements reflect ${f.reqEdition}`} style={{ flex: "0 0 auto", display: "inline-flex", color: "var(--warn-ink)" }}><Icon name="alert" style={{ width: 14, height: 14 }} /><span className="vh">Earlier edition: requirements reflect {f.reqEdition}</span></span> : null}</span>
    ) },
    { key: "kind", header: "Type", width: 96, nowrap: true, defaultHidden: tight >= 4, value: (f) => f.kind, sortBy: (f) => KORD[f.kind] ?? 3, render: (f) => f.kind },
    { key: "region", header: "Region", width: 90, nowrap: true, defaultHidden: tight >= 1, value: (f) => f.region || "-", render: (f) => f.region || "-" },
    { key: "ready", header: "Readiness", width: 114, nowrap: true, value: (f) => pctOf(f), render: (f) => {
      const p = pctOf(f);
      return <span style={{ display: "flex", gap: 8, alignItems: "center" }}><FwSegsBar fwId={f.id} min={40} />{fwAssessed(f.id) ? <span className="num t-body-sm-em" style={{ color: fwBand(p), flex: "0 0 auto", minWidth: "2.25rem", textAlign: "right" }}>{p}%</span> : <span className="num t-body-sm" title={NOT_ASSESSED} aria-label={NOT_ASSESSED} style={{ color: "var(--muted)", flex: "0 0 auto", minWidth: "2.25rem", textAlign: "right" }}>—</span>}</span>;
    } },
    { key: "band", header: "Compliance", width: 200, nowrap: true, value: (f) => (fwAssessed(f.id) ? fwBandOf(pctOf(f)).label : NOT_ASSESSED), sortBy: (f) => (fwAssessed(f.id) ? pctOf(f) : -1),
      render: (f) => { if (!fwAssessed(f.id)) return <Chip cls="neutral" icon="dot">{NOT_ASSESSED}</Chip>; const b = fwBandOf(pctOf(f)); return <Chip cls={b.chip} icon={b.icon}>{b.label}</Chip>; } },
    numCol("met", "Met", "Met", 72),
    numCol("partly", "Partly met", "Partially met", 110),
    numCol("notmet", "Not met", "Not met", 96),
    { key: "status", header: "Status", width: 100, nowrap: true, defaultHidden: tight >= 2, value: (f) => (fwSnoozed(f.id) ? "Snoozed" : "Active"), render: (f) => { const sn = fwSnoozed(f.id); return <Chip cls={sn ? "neutral" : "ok"} icon={sn ? "clock" : "check"}>{sn ? "Snoozed" : "Active"}</Chip>; } },
    { key: "scope", header: "Scope", width: 112, nowrap: true, defaultHidden: tight >= 3, value: (f) => (fwScopeIn(f.id) ? "In scope" : "Out of scope"), render: (f) => { const on = fwScopeIn(f.id); return <Chip cls={on ? "ok" : "neutral"} icon={on ? "check" : "dot"}>{on ? "In scope" : "Out of scope"}</Chip>; } },
    // I5: every row action in the labelled Actions column, in the same order on every row
    // A3: two or more actions fold into "More actions"
    { key: "act", header: "Actions", align: "end", locked: true, render: (f) => {
      const sn = fwSnoozed(f.id); const on = fwScopeIn(f.id);
      return <RowActions of={f.name} tour="frameworks-scope" actions={[
        admin && { label: sn ? "Resume" : "Snooze", icon: sn ? "play" : "pause", name: `${f.name}: ${sn ? "snoozed. Resume" : "active. Snooze"}`, run: () => toggleSnooze(f) },
        admin && { label: on ? "Take out of scope" : "Bring into scope", icon: on ? "x" : "plus", name: `${f.name}: ${on ? "in scope. Take out of scope" : "out of scope. Bring into scope"}`, run: () => toggleScope(f) },
        { label: "Details", icon: "ext", name: `Details for ${f.name}`, run: () => open(f.id) },
      ]} />;
    } },
  ];

  return (
    <Page mod="frameworks" acts={admin ? <button className="btn btn-primary" data-tour="frameworks-add" onClick={() => go("/ws/frameworks/new")}><Icon name="plus" />Add framework</button> : undefined}>
      <KpiStrip label="Library summary">
        <KpiTile label="In the library" value={frameworks.length} caption={`${inScope.length} in scope`} />
        <KpiTile label="Average readiness" value={avg === null ? "—" : avg + "%"} caption={avg === null ? "Not assessed yet" : `${assessed.length} assessed frameworks in scope`} />
        <KpiTile label="Open gaps" value={gaps} delta={gaps ? { tone: "watch", text: "To close" } : { tone: "good", text: "None" }} caption="Not met or not assessed" />
        <KpiTile label="Snoozed" value={snoozed} caption="Paused, not scored as due" />
      </KpiStrip>
      {/* Regulatory content stays draft until a person qualified in compliance has reviewed it (organisation rule) */}
      <p className="banner info" role="note" data-tour="frameworks-draft">Requirement-to-control mappings and applicability decisions are drafts. Qualified compliance staff review them before anyone relies on them.</p>
      <div className="card" data-tour="frameworks-table">
        <div className="c-body flush scroll" style={{ padding: 0 }}>
          <DataTable<Fw> id="frameworks" label="Frameworks" rows={rows} rowKey={(f) => f.id} columns={cols} searchText={(f) => `${f.name} ${f.title || ""} ${f.publisher || ""} ${f.id} ${f.region || ""}`}
            tabs={KINDS.map((k) => ({ key: k, label: k + "s", match: (f: Fw) => f.kind === k }))}
            filters={[{ key: "region", label: "Region", options: regions, get: (f: Fw) => f.region || "" }]}
            onOpen={(f) => open(f.id)} export={exportFw} />
        </div>
      </div>
    </Page>
  );
}
