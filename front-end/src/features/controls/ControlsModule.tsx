import { DATA, FW_ID, FW_SHORT, mappedFws } from "@/lib/data";
import { bumpData, useApp, useData, useModState } from "@/lib/store";
import { uiMessage } from "@/lib/grcSod";
import { wsLog } from "@/lib/audit";
import { useGo, useRoute } from "@/lib/route";
import { Chip, DataTable, Icon, IconAction, Page, RelTime, StatusChip, type DTColumn, Person } from "@/components/ui";
import { useLayer } from "@/components/shell/LayerProvider";
import * as svc from "@/features/controls/services/controls";
import { testChip } from "./controlDialogs";
import { AdoptForm } from "./AdoptForm";
import { API_ON, modAllowed } from "@/lib/rbac";
import { ControlDetail } from "./ControlDetail";
import { MappingMatrix, matrixCols } from "./MappingViews";
import { TestDetail } from "./TestDetail";
import { ControlFormPage, ExceptionFormPage, TestFormPage } from "./ControlForms";
import { scoped, scopedTests } from "@/services/audits";
import { saveDocument, useTableExport } from "@/components/kit/TableExport";
import { demoPeople, openBulkAssign } from "@/components/kit/BulkAssign";
import { runBulk } from "@/services/bulk";
import { openRequestEvidenceBulk } from "@/components/kit/EvidenceRequestForm";
import { whyCannotRequest } from "@/services/evidenceRequests";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Control = any;
type Test = any;
type View = "controls" | "tests" | "matrix" | "archived";
const VIEWS: [View, string][] = [["controls", "Controls"], ["tests", "Tests"], ["matrix", "Cross-framework matrix"]];
const STATUSES = ["All", "Pass", "Needs evidence", "Fail"];

function FwChips({ c, lim = 6 }: { c: any; lim?: number }) {
  const keys = mappedFws(c);
  const shown = keys.slice(0, lim), rest = keys.slice(lim);
  return (
    <>
      {shown.map((k, i) => <span key={k}>{i ? " " : ""}<span className="tag">{FW_SHORT[k] || k}</span></span>)}
      {rest.length ? <> <span className="tag" style={{ color: "var(--ink-2)", cursor: "default" }} title={rest.map((k) => FW_SHORT[k] || k).join(", ")}>+{rest.length}</span></> : null}
    </>
  );
}

/** `/ws/controls` is the register (controls, tests, matrix); `/new`, `/:id`, `/:id/exception`, `/test/new` and `/test/:id` are pages. */
export default function ControlsModule() {
  const route = useRoute();
  const { param, sub } = route;
  if (param === "new") return <ControlFormPage />;
  if (param === "test") return sub === "new" ? <TestFormPage /> : sub ? <TestDetail key={sub} id={sub} /> : <ControlsList />;
  if (param && sub === "exception") return <ExceptionFormPage key={param} id={param} />;
  if (param) return <ControlDetail key={param} id={param} />;
  return <ControlsList />;
}

function ControlsList() {
  useData();
  const L = useLayer();
  const go = useGo();
  const role = useApp((s) => s.role);
  const manageWhy = svc.whyCannotManage(), runWhy = svc.whyCannotRunTests();
  // an external auditor sees only what a live engagement shares, so an empty list needs its reason
  const emptyText = role === "auditor" ? "No engagement shares controls with you yet. They appear here when management opens one." : undefined;
  const controls: Control[] = scoped("controls", DATA.controls), tests: Test[] = scopedTests(DATA.tests); // an external auditor: only what is shared with them
  const archived: Control[] = scoped("controls", DATA.archivedControls); // BP-015: in no other list or count
  const [picked, setView] = useModState<View>("controls.view", "controls"); const view: View = picked === "archived" && !archived.length ? "controls" : picked;
  const [mxSel, setMxSel] = useModState<string[] | null>("controls.mxSel", null);
  const exportControls = useTableExport("controls"); const exportTests = useTableExport("control-tests"); // phase 3c-1: the tests table too
  // WS3 (decision D6) and WS4: assign owner, and request evidence (one evidence request per selected control)
  const assignOwner = (rows: Control[]) => openBulkAssign(L, { title: "Assign owner", noun: rows.length === 1 ? "control" : "controls", ids: rows.map((c) => String(c.id)),
    pick: { label: "Owner", help: "Nobody can make themselves the owner of a control.", demoPeople: demoPeople() },
    run: ({ person }) => runBulk("controls.owner", "Controls: assign owner", rows.map((c) => String(c.id)), { ownerId: person!.id }, (id) => svc.assignControlOwnerDemo(id, person!.name)) });

  const seg = (
    <div className="seg" role="tablist" data-tour="controls-views">
      {[...VIEWS, ...(archived.length ? [["archived", "Archived"] as [View, string]] : [])].map((v) => <button key={v[0]} role="tab" aria-selected={view === v[0]} onClick={() => setView(v[0])}>{v[1]}</button>)}
    </div>
  );

  const controlList = () => saveDocument(L, "controls.soa.exported", (token) => svc.exportControlList(token), "Control list exported");
  const matrixExport = () => saveDocument(L, "controls.matrix.exported", (token) => svc.exportMatrix(matrixCols(controls, mxSel), token), "Matrix exported");
  const syncAll = async () => {
    try {
      await svc.syncAllTests();
      wsLog("tests.synced", tests.length + " tests", "Control");
      L.toast("All tests synced (demo)"); bumpData();
    } catch (e) { L.toast(uiMessage(e), false); }
  };

  const acts = view === "controls" ? (
    <>
      {modAllowed(role, "ws", "frameworks") ? <IconAction icon="frameworks" label="Frameworks" onClick={() => go("/ws/frameworks")} /> : null}
      {API_ON && !manageWhy ? <button className="btn btn-secondary" data-tour="controls-adopt" onClick={() => L.openModal("Adopt controls from the library", (close) => <AdoptForm close={close} />)}><Icon name="controls" />Adopt from library</button> : null}
      {!manageWhy ? <button className="btn btn-primary" data-tour="controls-add" onClick={() => go("/ws/controls/new")}><Icon name="plus" />Add custom control</button> : null}
    </>
  ) : view === "tests" ? (
    <>
      <button className="btn btn-secondary" disabled={!!runWhy} title={runWhy || undefined} onClick={syncAll}><Icon name="refresh" />Sync all</button>
      {!manageWhy ? <button className="btn btn-primary" onClick={() => go("/ws/controls/test/new")}><Icon name="plus" />Build custom test</button> : null}
    </>
  ) : null;

  const cols: DTColumn<Control>[] = [
    { key: "id", header: "Control", nowrap: true, value: (c) => c.id, locked: true, render: (c) => <span className="strong num">{c.id}</span> },
    { key: "title", header: "Title", value: (c) => c.title, render: (c) => c.title },
    { key: "domain", header: "Domain", value: (c) => c.domain, render: (c) => c.domain },
    { key: "map", header: "Mapped to", value: (c) => mappedFws(c).map((k) => FW_SHORT[k] || k).join(" "), render: (c) => <div style={{ maxWidth: 220 }}><FwChips c={c} /></div> },
    { key: "owner", header: "Owner", value: (c) => c.owner, render: (c) => <Person name={c.owner} /> },
    { key: "status", header: "Status", value: (c) => c.status, render: (c) => <StatusChip s={c.status} /> },
  ];
  /* Roles that cannot create see why, in text, instead of a faded create button whose reason is only a hover title. */
  const manageNote = manageWhy && view !== "matrix" ? <p className="field help" role="note" style={{ margin: 0 }}>{manageWhy}</p> : null;
  const testLabel = (r: string) => (r === "Pass" ? "Pass" : r === "Fail" ? "Fail" : "Needs evidence");
  const testTabs = ["Pass", "Needs evidence", "Fail"].filter((x) => tests.some((t: Test) => testLabel(t.result) === x));
  const testCols: DTColumn<Test>[] = [
    { key: "id", header: "ID", nowrap: true, locked: true, width: 110, value: (t) => t.id, render: (t) => <span className="strong num">{t.id}</span> },
    { key: "name", header: "Title", value: (t) => t.name, locked: true, render: (t) => <span className="strong">{t.name}</span> },
    { key: "source", header: "Source", value: (t) => t.source, render: (t) => t.source },
    { key: "supports", header: "Supports", value: (t) => t.controls.join(" "), render: (t) => <>{t.controls.map((c: string, i: number) => <span key={c}>{i ? " " : ""}<span className="tag num">{c}</span></span>)}</> },
    { key: "cadence", header: "Cadence", value: (t) => t.cadence, render: (t) => t.cadence },
    { key: "last", header: "Result recorded", value: (t) => t.last, render: (t) => <span style={{ color: "var(--muted)" }}><RelTime at={t.last} /></span> },
    { key: "result", header: "Result", value: (t) => t.result, render: (t) => <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 6 }}>{testChip(t.result)}{t.pending ? <Chip cls="warn" icon="clock">Awaiting sign-off</Chip> : null}</span> },
  ];

  if (view === "tests") {
    return (
      <Page mod="controls" acts={acts}>
        {manageNote}
        <div className="card">
          <div className="c-head">{seg}</div>
          <div className="c-body flush scroll" data-tour="controls-tests" style={{ padding: 0 }} id="testsBody">
            <DataTable<Test> id="tests" label="Tests" rows={tests} rowKey={(t) => t.id} columns={testCols} searchText={(t) => `${t.id} ${t.name} ${t.source} ${t.controls.join(" ")}`}
              tabs={[...testTabs.map((x) => ({ key: x, label: x, match: (t: Test) => testLabel(t.result) === x })), ...(tests.some((t: Test) => t.pending) ? [{ key: "signoff", label: "Awaiting sign-off", match: (t: Test) => !!t.pending }] : [])]}
              filters={[{ key: "source", label: "Source", options: Array.from(new Set<string>(tests.map((t: Test) => String(t.source)))), get: (t: Test) => t.source }]}
              onOpen={(t) => go(`/ws/controls/test/${encodeURIComponent(t.id)}`)} export={exportTests} />
          </div>
        </div>
      </Page>
    );
  }

  if (view === "archived") {
    const goneCols: DTColumn<Control>[] = [...cols.filter((c) => ["id", "title", "domain", "owner"].includes(c.key)),
      { key: "archivedAt", header: "Archived", value: (c) => c.archived.at, render: (c) => <span style={{ color: "var(--muted)" }}><RelTime at={c.archived.at} /></span> },
      { key: "archivedBy", header: "Archived by", value: (c) => c.archived.by, render: (c) => <Person name={c.archived.by} /> },
      { key: "reason", header: "Reason", value: (c) => c.archived.reason, render: (c) => c.archived.reason },
      { key: "restore", header: "Restore", value: (c) => (svc.pendingRestore(c.id) ? "Waiting for approval" : ""), emptyWhen: (c) => !svc.pendingRestore(c.id), render: (c) => (svc.pendingRestore(c.id) ? <Chip cls="warn" icon="clock">Waiting for approval</Chip> : <span style={{ color: "var(--muted)" }}>—</span>) }];
    return (
      <Page mod="controls" acts={acts}>
        <div className="card">
          <div className="c-head" style={{ flexWrap: "wrap", gap: 10 }}>{seg}</div>
          <div className="c-body flush scroll" style={{ padding: 0 }} id="ctrlArchivedBody">
            <DataTable<Control> id="controls-archived" label="Archived controls" rows={archived} rowKey={(c) => c.id} columns={goneCols} searchText={(c) => `${c.id} ${c.title} ${c.owner} ${c.domain} ${c.archived.by} ${c.archived.reason}`}
              onOpen={(c) => go(`/ws/controls/${encodeURIComponent(c.id)}`)} />
          </div>
        </div>
      </Page>
    );
  }

  if (view === "matrix") {
    return (
      <Page mod="controls" acts={acts}>
        <div className="card">
          <div className="c-head">{seg}</div>
          <div className="c-body scroll" id="matrixBody"><MappingMatrix controls={controls} sel={mxSel} setSel={setMxSel} moreExports={[{ label: "Matrix as shown", note: "The catalogues chosen as columns, with requirement counts", format: "CSV", run: matrixExport }]} /></div>
        </div>
      </Page>
    );
  }

  return (
    <Page mod="controls" acts={acts}>
      {manageNote}
      <div className="card">
        <div className="c-head" style={{ flexWrap: "wrap", gap: 10 }}>
          {seg}
        </div>
        <div className="c-body flush scroll" data-tour="controls-table" id="ctrlBody" style={{ padding: 0 }}>
          <DataTable<Control> id="controls" label="Controls" rows={controls} rowKey={(c) => c.id} columns={cols} searchText={(c) => `${c.id} ${c.title} ${c.owner} ${c.domain}`}
            tabs={STATUSES.filter((x) => x !== "All").map((x) => ({ key: x, label: x, match: (c: Control) => c.status === x }))}
            filters={[{ key: "fw", label: "Framework", options: scoped("frameworks", DATA.frameworks).map((f) => f.id), labels: FW_ID, get: () => "", test: (c: Control, want: string) => !!(c.map && c.map[want]) }]}
            onOpen={(c) => go(`/ws/controls/${encodeURIComponent(c.id)}`)} emptyText={emptyText} export={exportControls} exportTour="controls-soa" exportMore={[{ label: "Control list", note: "Every control with its owner, status and mapped frameworks, ignoring filters", format: "CSV", run: controlList }]} bulk={manageWhy ? undefined : [{ label: "Assign owner", icon: "user", run: assignOwner }, ...(whyCannotRequest() ? [] : [{ label: "Request evidence", icon: "evidence", run: (rows: Control[]) => openRequestEvidenceBulk(L, rows.map((c) => String(c.id))) }])]} />
        </div>
      </div>
    </Page>
  );
}
