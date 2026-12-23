import { Fragment, useCallback, useEffect, useState } from "react";
import { Chip, DataTable, Empty, Icon, Segmented, Skeleton, StatusChip, type DTColumn } from "@/components/ui";
import { RequestsTable, apiMessage, utcMin } from "@/components/kit/serverRequests";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { headCsvLine } from "@/lib/auditHead";
import { toCsv } from "@/lib/dataTable";
import { parsePackageEntry } from "@/lib/evidencePackage";
import { downloadText } from "@/lib/format";
import { downloadRopa } from "@/lib/ropa";
import { REASON_MIN } from "@/lib/rules";
import { safeFileName } from "@/lib/security";
import { bumpData, useData } from "@/lib/store";
import * as svc from "@/services/platform";
import { RopaRegister } from "@/features/auditlog";

/* Audit Logs (Admin Console) in production, GAP-083 (Low batch 3b): the platform's RoPA register and the evidence package, from the server.
   Reading them is for any platform staff (no elevation). Owner decision 2026-12-05: every file (the log for a range of days, the register, an
   evidence package) is a request another elevated super admin approves under Export requests; the requester then downloads it there, once,
   within 24 hours of the approval. The server records the request, the decision and the download (services/platform.ts). */
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const API_VIEWS: [string, string][] = [["log", "Platform log"], ["ropa", "RoPA register"], ["exp", "Evidence package"], ["req", "Export requests"]];
export function ViewTabs({ view, setView }: { view: string; setView: (v: string) => void }) {
  return <div className="seg" role="tablist" aria-label="Audit log views" data-tour="adminlog-views">{API_VIEWS.map((x) => <button key={x[0]} role="tab" aria-selected={view === x[0]} onClick={() => setView(x[0])}>{x[1]}</button>)}</div>;
}

const EXPORT_KIND = "platform-audit-export";
const EXPORT_COLS = ["seq", "at", "actor", "action", "target", "ip", "chainN", "hash"] as const;
const SECOND_STEP = "A second platform super admin, in an elevated session, approves it under Export requests (the request expires after 24 hours). You then download the file there, once, within 24 hours of the approval. The request, the decision and the download are recorded in the platform log.";

/** Saves an approved export in the browser, in the same format as before exports needed an approval. */
function save(f: svc.PlatformExportFile): boolean {
  if (f.what === "ropa") return downloadRopa(f.format, f.activities);
  if (f.what === "package") return downloadText(safeFileName(f.fileName), f.content, "application/json;charset=utf-8");
  const csv = toCsv([...EXPORT_COLS], f.entries.map((e) => EXPORT_COLS.map((k) => (k === "at" ? new Date(e.at).toISOString() : String(e[k] ?? "")))));
  return downloadText(`platform-audit-${f.from}-to-${f.to}.csv`, f.chainHead ? `${csv}\r\n${headCsvLine(f.chainHead)}` : csv, "text/csv;charset=utf-8"); // GAP-069: the chain's head, to check against later
}

/** Asks for an export (what, the days or the format, and why). Nothing leaves until a different elevated super admin approves it. */
export function AskExport({ what, close }: { what: svc.PlatformExportWhat; close: () => void }) {
  const L = useLayer(); const [today] = useState(() => isoDay(Date.now()));
  const [from, setFrom] = useState(() => isoDay(Date.now() - 29 * 86400_000)); const [to, setTo] = useState(today);
  const [format, setFormat] = useState<"json" | "csv">("csv"); const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false); const [err, setErr] = useState("");
  const days = what !== "ropa";
  const go = async () => {
    if (busy) return;
    if (reason.trim().length < REASON_MIN) { setErr(`Give a reason of at least ${REASON_MIN} characters.`); return; }
    setBusy(true); setErr("");
    try {
      await svc.requestPlatformExport(days ? { what, from, to, reason } : { what, format, reason });
      close(); bumpData(); L.toast("Export requested. It is under Export requests until a second platform super admin decides.");
    } catch (e) { setErr(apiMessage(e, "Could not ask for the export")); setBusy(false); }
  };
  const help = what === "log" ? "Every platform entry of these days, as CSV, ending with the chain head to check the log against later."
    : what === "package" ? "Every platform log entry of these days (oldest first), the RoPA register, the SHA-256 of each, and the chain's verification and head, as one JSON file for an auditor. It is not signed: keep the chain head, and the daily signed checkpoint covers it from the next day."
    : "The platform's RoPA register, as JSON or CSV.";
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }} id="ax-help">{help} {SECOND_STEP}</p>
      {days ? (
        <>
          <div className="field"><label htmlFor="ax-from">First day (UTC)</label><input className="input num" id="ax-from" type="date" value={from} max={to} onChange={(e) => { setFrom(e.target.value); setErr(""); }} aria-describedby="ax-help ax-err" /></div>
          <div className="field"><label htmlFor="ax-to">Last day (UTC)</label><input className="input num" id="ax-to" type="date" value={to} min={from} max={today} onChange={(e) => { setTo(e.target.value); setErr(""); }} aria-describedby="ax-help ax-err" /></div>
        </>
      ) : <div className="field"><Segmented<"json" | "csv"> label="Format" value={format} onChange={setFormat} options={[{ value: "csv", label: "CSV" }, { value: "json", label: "JSON" }]} /></div>}
      <div className="field"><label htmlFor="ax-reason">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="ax-reason" data-focus rows={3} maxLength={300} style={{ resize: "vertical" }} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby="ax-help ax-err" /></div>
      <p className="field help errmsg" id="ax-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button className="btn btn-secondary" onClick={close}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || (days && (!from || !to || from > to))} onClick={go}>Ask for approval</button>
      </LayerFoot>
    </>
  );
}

/** The platform's Record of Processing Activities, read-only (kept with the code; a draft for the data protection officer's review). */
export function ApiRopaView({ tabs }: { tabs: React.ReactNode }) {
  const L = useLayer(); const [res, setRes] = useState<{ activities: svc.RopaActivity[]; note: string } | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.platformRopa().then((x) => { if (on) setRes(x); }, (e) => { if (on) setErr(apiMessage(e, "Could not load the RoPA register")); }); return () => { on = false; }; }, []);
  return (
    <div className="card" data-tour="adminlog-table">
      <div className="c-head" style={{ flexWrap: "wrap", gap: 8 }}>{tabs}
        <div className="r"><button className="btn btn-secondary sm" data-tour="adminlog-export" disabled={!res} onClick={() => L.openModal("Ask to export the RoPA register", (close) => <AskExport what="ropa" close={close} />)}><Icon name="download" />Ask for an export</button></div></div>
      <div className="c-body scroll" style={{ minHeight: 0 }}>
        {err ? <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p> : res ? <RopaRegister activities={res.activities} intro={res.note} /> : <Skeleton />}
      </div>
    </div>
  );
}

type PackageEntry = svc.PlatformAuditEntry;
const PACKAGE_ACTION = "evidence.package.generated";
/** Asking for an evidence package of whole UTC days, and the packages made so far (the platform log's own evidence.package.generated entries). */
export function ApiPackageView({ tabs }: { tabs: React.ReactNode }) {
  const v = useData(); const L = useLayer();
  const [list, setList] = useState<PackageEntry[] | null>(null); const [listErr, setListErr] = useState("");
  const load = useCallback(() => svc.platformAudit({ action: PACKAGE_ACTION }).then((x) => { setList(x.entries); setListErr(""); }, (e) => setListErr(apiMessage(e, "Could not load the packages"))), []);
  useEffect(() => { void load(); }, [v, load]);
  const ref = (e: PackageEntry) => parsePackageEntry(e.target)?.id ?? e.target;
  const cols: DTColumn<PackageEntry>[] = [
    { key: "id", header: "Package", width: 230, value: ref, locked: true, nowrap: true, render: (e) => <span className="strong num">{ref(e)}</span> },
    { key: "at", header: "Generated (UTC)", width: 185, nowrap: true, value: (e) => e.at, render: (e) => <span className="num">{utcMin(e.at)}</span> },
    { key: "actor", header: "By", grow: true, value: (e) => e.actor, render: (e) => e.actor },
    { key: "days", header: "Days (UTC)", width: 215, nowrap: true, value: (e) => { const p = parsePackageEntry(e.target); return p ? `${p.from} to ${p.to}` : ""; }, render: (e) => { const p = parsePackageEntry(e.target); return p ? <span className="num">{p.from} to {p.to}</span> : "—"; } },
    { key: "entries", header: "Entries", width: 90, align: "end", value: (e) => parsePackageEntry(e.target)?.entries ?? 0, render: (e) => <span className="num">{parsePackageEntry(e.target)?.entries ?? "—"}</span> },
    { key: "sha", header: "Entries SHA-256", defaultHidden: true, value: (e) => parsePackageEntry(e.target)?.entriesSha256 ?? "", render: (e) => <span className="num">{parsePackageEntry(e.target)?.entriesSha256 ?? "—"}</span> },
  ];
  /** The whole entry, digests in full, to compare with a package an auditor holds. */
  const open = (e: PackageEntry) => {
    const p = parsePackageEntry(e.target);
    const f: [string, React.ReactNode][] = p ? [["Generated (UTC)", utcMin(e.at)], ["By", e.actor], ["Days (UTC)", `${p.from} to ${p.to}`], ["Entries", p.entries], ["Entries SHA-256", p.entriesSha256],
      ["RoPA activities", p.ropaActivities], ["RoPA SHA-256", p.ropaSha256], ["Chain", p.chain]] : [["Generated (UTC)", utcMin(e.at)], ["By", e.actor], ["Entry", e.target]];
    L.openDrawer(`Evidence package ${ref(e)}`, PACKAGE_ACTION, (
      <dl className="meta-grid lstart" style={{ margin: 0 }}>{f.map(([k, val]) => <Fragment key={k}><dt>{k}</dt><dd className={/SHA-256|Entry/.test(k) ? "num" : undefined} style={{ overflowWrap: "anywhere" }}>{val}</dd></Fragment>)}</dl>
    ));
  };
  return (
    <div className="card" data-tour="adminlog-table">
      <div className="c-head" style={{ flexWrap: "wrap", gap: 8 }}>{tabs}</div>
      <div className="c-body scroll" style={{ minHeight: 0, display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <div className="sectitle" style={{ marginTop: 0 }}>Evidence export package</div>
          <p className="field help" style={{ margin: "0 0 10px" }}>Every platform log entry of a range of days (oldest first), the RoPA register, the SHA-256 of each, and the chain&apos;s verification and head, as one JSON file for an auditor. When it is made, the package is recorded in the platform log with your name, the range, the number of entries and both digests. {SECOND_STEP}</p>
          <button className="btn btn-primary" onClick={() => L.openModal("Ask for an evidence package", (close) => <AskExport what="package" close={close} />)}><Icon name="download" />Ask for a package</button>
        </div>
        <div>
          <div className="sectitle">Packages generated</div>
          {listErr ? <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{listErr}</span></p>
            : !list ? <Skeleton />
            : list.length ? <DataTable<PackageEntry> id="platform-packages-api" label="Evidence packages generated" rows={list} rowKey={(e) => String(e.seq)} columns={cols} searchText={(e) => `${e.actor} ${e.target}`} onOpen={open} />
            : <Empty icon="download" title="No packages yet">Ask for a package to give an auditor a range of the platform log with the RoPA register.</Empty>}
        </div>
      </div>
    </div>
  );
}

type ExportRow = svc.PlatformExportRequest;
/** Owner decision 2026-12-05: your export requests and their downloads, and every export request to approve or reject (a different elevated
 *  super admin; nobody decides their own). The server checks every rule again; the buttons only reflect them. */
export function ApiExportsView({ tabs }: { tabs: React.ReactNode }) {
  const v = useData(); const L = useLayer();
  const [rows, setRows] = useState<ExportRow[] | null>(null); const [err, setErr] = useState(""); const [busy, setBusy] = useState("");
  useEffect(() => { let on = true; svc.listPlatformExports().then((x) => { if (on) { setRows(x.filter((r) => r.mine)); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load your exports")); }); return () => { on = false; }; }, [v]);
  const get = async (r: ExportRow) => {
    if (busy) return; setBusy(r.id);
    try { const ok = save(await svc.downloadPlatformExport(r.id)); L.toast(ok ? "Downloaded (recorded in the platform log). This export cannot be downloaded again." : "Download is not available in this browser", ok); }
    catch (e) { L.toast(apiMessage(e, "Could not download the export"), false); }
    finally { setBusy(""); bumpData(); }
  };
  const loadAll = useCallback(async () => (await svc.listPlatformRequests()).filter((a) => a.kind === EXPORT_KIND), []);
  const decide = useCallback((id: string, d: "approve" | "reject" | "withdraw", reason?: string) => (d === "withdraw" ? svc.withdrawPlatformExport(id) : svc.decidePlatformRequest(id, d, reason)), []);
  const state = (r: ExportRow) => r.download === "Ready" ? <Chip cls="ok" icon="download">Ready to download</Chip> : r.download === "Downloaded" ? <Chip cls="info" icon="check">Downloaded</Chip>
    : r.download === "Window ended" ? <Chip cls="warn" icon="clock">Window ended</Chip> : r.status === "Pending" ? <Chip cls="warn" icon="clock">Waiting for approval</Chip> : <StatusChip s={r.status} />;
  const cols: DTColumn<ExportRow>[] = [
    { key: "title", header: "Export", grow: true, locked: true, value: (r) => r.title, render: (r) => <span className="strong">{r.title}</span> },
    { key: "reason", header: "Reason", value: (r) => r.reason ?? "", render: (r) => r.reason || "—" },
    { key: "state", header: "Status", width: 190, nowrap: true, value: (r) => r.download ?? r.status, render: state },
    { key: "when", header: "Requested (UTC)", width: 185, nowrap: true, value: (r) => r.createdAt, render: (r) => <span className="num">{utcMin(r.createdAt)}</span> },
    { key: "by", header: "Approved by", width: 170, value: (r) => r.approvedBy ?? "", render: (r) => r.approvedBy ?? "—" },
    { key: "until", header: "Download until (UTC)", width: 195, nowrap: true, value: (r) => r.downloadUntil ?? 0, render: (r) => (r.downloadUntil ? <span className="num">{utcMin(r.downloadUntil)}</span> : "—") },
    { key: "act", header: "Actions", width: 140, render: (r) => (r.download === "Ready" ? <button className="btn btn-primary sm" disabled={!!busy} aria-label={`Download: ${r.title}`} onClick={() => void get(r)}><Icon name="download" />Download</button> : null) },
  ];
  return (
    <div className="card" data-tour="adminlog-table">
      <div className="c-head" style={{ flexWrap: "wrap", gap: 8 }}>{tabs}</div>
      <div className="c-body scroll" style={{ minHeight: 0, display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <div className="sectitle" style={{ marginTop: 0 }}>Your exports</div>
          <p className="field help" style={{ margin: "0 0 10px" }}>Ask for an export from Platform log, RoPA register or Evidence package. Once a second platform super admin approves it, download it here: only you, once, within 24 hours of the approval. Ask again for another copy.</p>
          {err ? <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>
            : !rows ? <Skeleton />
            : rows.length ? <DataTable<ExportRow> id="platform-exports-mine-api" label="Your exports" rows={rows} rowKey={(r) => r.id} columns={cols} searchText={(r) => `${r.title} ${r.reason} ${r.status}`} />
            : <Empty compact icon="download" title="No exports asked for yet">Your export requests and their downloads appear here.</Empty>}
        </div>
        <div>
          <div className="sectitle">Export requests to decide</div>
          <RequestsTable id="platform-exports-api" load={loadAll} decide={decide}
            note="Every export of the platform log, the RoPA register or an evidence package needs a second platform super admin, in an elevated session. Nobody approves their own request. A request expires after 24 hours; an approved export can be downloaded once, by the person who asked, within 24 hours." />
        </div>
      </div>
    </div>
  );
}
