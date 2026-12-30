import { Chip, DataTable, Icon, Page, When, activate, type DTColumn, ExportMenu } from "@/components/ui";
import { WS_AUDIT, entryInstant, onBehalfOfEntry } from "@/lib/audit";
import { ropaById, ropaFor } from "@/lib/ropa";
import { useApp, useData, useModState } from "@/lib/store";
import { subNavFor } from "@/lib/subnav";
import { useLayer } from "@/hooks/useLayer";
import { API_ON } from "@/lib/rbac";
import { uiMessage } from "@/lib/grcSod";
import * as svc from "@/features/auditlog/services/auditlog";
import { ChainView } from "./ChainView";
import { EvidenceView } from "./EvidenceView";
import { RopaRegister } from "./RopaRegister";
import { ApiRopaRegister, RopaReview } from "./ApiRopaRegister";
import { ApprovalsPanel } from "@/components/kit/sodKit";
import { g4Meta } from "@/services/ws";
import { approvals } from "@/lib/approvals";
import { askStepUp } from "@/components/kit/TableExport";
import { exportTable } from "@/services/exports";
import { ApiError } from "@/services/http";
import { STEP_UP_REQUIRED, exportPurpose } from "@/lib/exportPolicy";
import { ROPA } from "@/lib/platform";

const RISKY = "Could not complete that action";
type Entry = (typeof WS_AUDIT)[number];

export default function AuditLogModule() {
  useData();
  const L = useLayer();
  const role = useApp((s) => s.role); const can = svc.canManageAuditLog(role); // false: an Internal Auditor, who reads the entries and the chain
  const nav = subNavFor("auditlog", role)!; const VIEWS = nav.items; // the sidebar sub-nav shares this state key
  const [v, setV] = useModState<string>(nav.stateKey, nav.initial);
  const view = VIEWS.some((x) => x[0] === v) ? v : "log";
  const chain = svc.chainStatus(); const checked = svc.checkedText(chain);
  const run = async (fn: () => Promise<unknown>, done: (r: unknown) => void) => {
    try { done(await fn()); } catch (e) { L.toast(API_ON ? uiMessage(e) : RISKY, false); }
  };
  const doVerify = () => run(svc.verifyChain, (ok) => L.toast(ok ? "Chain verified: intact" : "Chain verification FAILED", !!ok));
  /* WS3: the audit log's exports (with their chain heads) need the audit log's export permission and a fresh step-up: asked when refused */
  const stepped = async <T,>(fn: (token?: string) => Promise<T>): Promise<T | null> => {
    try { return await fn(); }
    catch (e) { if (!(e instanceof ApiError && e.code === STEP_UP_REQUIRED)) throw e; const t = await askStepUp(L, exportPurpose("auditlog")); return t ? fn(t) : null; }
  };
  const doExport = (fmt: "json" | "csv") => run(() => stepped((t) => svc.exportLog(fmt, t)), (ok) => { if (ok !== null) L.toast("Audit log exported (" + fmt.toUpperCase() + ")"); });
  // BP-021: the export follows the register's role filter
  const [dt] = useModState<{ filters?: Record<string, string> } | null>("dt.ropa-register", null); const ropaRole = API_ON && dt?.filters?.role && dt.filters.role !== "All" ? dt.filters.role : "";
  const doRopa = (fmt: "json" | "csv") => run(() => exportTable("ropa", ropaRole ? { filters: { role: ropaRole } } : {}, ROPA, (p) => askStepUp(L, p), undefined, fmt), (r) => { if (r) L.toast("RoPA register exported (" + fmt.toUpperCase() + ")"); });
  const doPackage = () => run(() => stepped((t) => svc.generatePackage(t)), (id) => { if (id !== null) L.toast("Evidence package " + String(id) + " generated"); });
  const ropaNote = (what: string) => (view === "ropa" && ropaRole ? `${what}; filtered: ${ropaRole}` : what);
  const expBtns = (fn: (f: "json" | "csv") => void) => (
    <ExportMenu of={view === "ropa" ? "RoPA register" : "audit log"} tour="auditlog-export" items={[{ label: view === "ropa" ? "RoPA register" : "Audit log", note: ropaNote("For another system to read"), format: "JSON", whyNot: can ? null : "Not permitted", run: () => fn("json") }, { label: view === "ropa" ? "RoPA register" : "Audit log", note: ropaNote("For a spreadsheet"), format: "CSV", whyNot: can ? null : "Not permitted", run: () => fn("csv") }]} />
  );
  const acts = !can ? undefined : view === "ropa" ? expBtns(doRopa) : view === "exp" ? undefined : view === "log" ? expBtns(doExport) : undefined;
  const rows = WS_AUDIT.slice().reverse();
  const adopted = new Map((g4Meta.get().auditlog.ropa ?? []).filter((a) => a.status !== "Retired" && a.template).map((a) => [a.template!, a.id]));
  const ropaOf = (l: Entry) => { const ref = ropaById(ropaFor(l))?.id ?? ""; return API_ON ? (ref && adopted.get(ref)) || "" : ref; };
  const cols: DTColumn<Entry>[] = [
    { key: "seq", header: "#", value: (l) => l.seq, render: (l) => <span className="num" style={{ color: "var(--muted)" }}>{l.seq}</span> },
    { key: "at", header: "Timestamp", value: (l) => l.at, render: (l) => <span className="num" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}><When at={entryInstant(l)} /></span> },
    { key: "cat", header: "Category", value: (l) => l.cat, render: (l) => <Chip cls="neutral">{l.cat}</Chip> },
    // WS1: an action taken under a delegation reads "<delegate> on behalf of <delegator>"
    { key: "actor", header: "Actor", value: (l) => l.actor, locked: true, render: (l) => <span className="strong" style={{ whiteSpace: "nowrap" }}>{l.actor}</span> },
    { key: "behalf", header: "On behalf of", value: (l) => onBehalfOfEntry(l) ?? "", emptyWhen: (l) => !onBehalfOfEntry(l),
      render: (l) => { const b = onBehalfOfEntry(l); return b ? <span data-testid="audit-behalf" style={{ whiteSpace: "nowrap" }}>{b}</span> : <span style={{ color: "var(--faint)" }}>—</span>; } },
    { key: "action", header: "Action", value: (l) => l.action, render: (l) => <span className="num">{l.action}</span> },
    { key: "target", header: "Target", value: (l) => l.target, render: (l) => <span style={{ display: "block", minWidth: 160, maxWidth: 320 }}>{l.target}</span> },
    // GAP-072: production suggests the company's own activity adopted from the reference activity the event's kind points to (lib/ropa.ts
    // ropaFor, a heuristic); the demonstration build shows the reference activity itself
    ...(can ? [{ key: "ropa", header: API_ON ? "RoPA activity (suggested)" : "RoPA activity", value: (l) => ropaOf(l), render: (l) => {
      const id = ropaOf(l);
      return id ? <span className="tag num" style={{ cursor: "pointer" }} aria-label={`Open RoPA register, ${id}`} title={API_ON ? "Suggested from the kind of event; your DPO confirms it" : undefined} {...activate(() => setV("ropa"))}>{id}</span> : <span style={{ color: "var(--faint)" }}>—</span>;
    } } satisfies DTColumn<Entry>] : []),
    { key: "hash", header: "Hash", value: (l) => l.hash, render: (l) => <span className="num" title={l.hash} style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{API_ON && l.hash ? l.hash.slice(0, 12) + "…" : l.hash}</span> },
  ];
  return (
    <Page mod="auditlog" acts={acts}>
      {/* GAP-072: on the RoPA view, and on any view while a RoPA request waits (an approver arrives here from My Work) */}
      {can && API_ON && (view === "ropa" || approvals.get().list.some((a) => a.kind.startsWith("ropa.") && a.status === "Pending")) ? <ApprovalsPanel prefix="ropa." title="RoPA approvals" review={(a) => <RopaReview a={a} />} /> : null}
      {can ? null : <p className="field help" role="note" style={{ margin: 0, maxWidth: "none", display: "flex", gap: 6 }}><Icon name="lock" />{svc.AUDIT_READ_ONLY}</p>}
      <div className="card" style={{ flex: "0 1 auto", minHeight: 0 }}>
        <div className="c-head" style={{ flexWrap: "wrap", gap: 8 }}>
          <div className="tabs" role="tablist" aria-label="Audit log views" data-tour="auditlog-views">{VIEWS.map((x) => <button key={x[0]} className="tab" role="tab" data-tour={x[0] === "ropa" ? "auditlog-ropa" : undefined} aria-selected={view === x[0]} onClick={() => setV(x[0])}>{x[1]}</button>)}</div>
          <span className="r" style={{ marginLeft: "auto", fontSize: "var(--type-body-sm-size)" }} role="status" data-tour="auditlog-status">
            {chain.state === "unchecked" ? <span style={{ color: "var(--muted)" }}><Icon name="clock" /> Not verified yet{can ? ": use Chain integrity" : ""}</span>
              : chain.state === "intact" ? <span style={{ color: "var(--ok-ink)" }}><Icon name="check" /> {API_ON ? `Verified ${svc.lastVerified()}: Chain intact${checked ? `, ${checked}` : ""}${WS_AUDIT.length >= 500 ? ` (newest 500 shown${can ? "; export for all" : ""})` : ""}` : `Chain intact, ${WS_AUDIT.length} entries`}</span> : <span style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> Chain broken</span>}
          </span>
        </div>
        <div className={`c-body ${view === "log" ? "flush" : ""} scroll`} style={view === "log" ? { padding: 0 } : undefined} id="audBodyL" data-tour="auditlog-body" tabIndex={0} role="region" aria-label="Audit log entries">
          {view === "chain" ? <ChainView chain={chain} onVerify={doVerify} can={can} />
            : view === "ropa" ? (API_ON ? <ApiRopaRegister /> : <RopaRegister entries={WS_AUDIT} intro="Record of Processing Activities under GDPR Article 30: the product's reference template, a synthetic sample. In production each company keeps its own register here, and a second company admin approves every version. Each event is tagged to one of these activities; confirm with the DPO before relying on it." />)
            : view === "exp" ? <EvidenceView onGenerate={doPackage} can={can} />
            : (
              <DataTable<Entry> id="audit-log" label="Audit log" rows={rows} rowKey={(l) => String(l.seq)} columns={cols} searchText={(l) => `${l.actor} ${onBehalfOfEntry(l) ?? ""} ${l.action} ${l.target} ${l.cat}`}
                tabs={svc.AUDIT_CATS.filter((c) => c !== "All").map((c) => ({ key: c, label: c, match: (l: Entry) => l.cat === c }))} />
            )}
        </div>
      </div>
    </Page>
  );
}
