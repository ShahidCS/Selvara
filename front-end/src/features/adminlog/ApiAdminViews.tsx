import { Fragment, useCallback, useEffect, useState } from "react";
import { DataTable, Empty, Icon, Skeleton, type DTColumn } from "@/components/ui";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { useLayer } from "@/hooks/useLayer";
import { parsePackageEntry } from "@/lib/evidencePackage";
import { downloadText } from "@/lib/format";
import { downloadRopa } from "@/lib/ropa";
import { safeFileName } from "@/lib/security";
import { useData } from "@/lib/store";
import * as svc from "@/services/platform";
import { RopaRegister } from "@/features/auditlog";

/* Audit Logs (Admin Console) in production, GAP-083 (Low batch 3b): the platform's RoPA register and the evidence package, from the server.
   Both are reads for any platform staff (no elevation); every file is recorded in the platform log by the server before it answers. */
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const API_VIEWS: [string, string][] = [["log", "Platform log"], ["ropa", "RoPA register"], ["exp", "Evidence package"]];
export function ViewTabs({ view, setView }: { view: string; setView: (v: string) => void }) {
  return <div className="seg" role="tablist" aria-label="Audit log views" data-tour="adminlog-views">{API_VIEWS.map((x) => <button key={x[0]} role="tab" aria-selected={view === x[0]} onClick={() => setView(x[0])}>{x[1]}</button>)}</div>;
}

/** The platform's Record of Processing Activities, read-only (kept with the code; a draft for the data protection officer's review). */
export function ApiRopaView({ tabs }: { tabs: React.ReactNode }) {
  const L = useLayer(); const [res, setRes] = useState<{ activities: svc.RopaActivity[]; note: string } | null>(null); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { let on = true; svc.platformRopa().then((x) => { if (on) setRes(x); }, (e) => { if (on) setErr(apiMessage(e, "Could not load the RoPA register")); }); return () => { on = false; }; }, []);
  const exp = async (fmt: "json" | "csv") => {
    setBusy(true);
    try { const { activities } = await svc.exportPlatformRopa(fmt); const ok = downloadRopa(fmt, activities); L.toast(ok ? `RoPA register exported (${fmt.toUpperCase()}, recorded in the platform log)` : "Download is not available in this browser", ok); }
    catch (e) { L.toast(apiMessage(e, "Could not export the RoPA register"), false); }
    finally { setBusy(false); }
  };
  return (
    <div className="card" data-tour="adminlog-table">
      <div className="c-head" style={{ flexWrap: "wrap", gap: 8 }}>{tabs}
        <div className="r"><button className="btn btn-secondary sm" data-tour="adminlog-export" disabled={!res || busy} onClick={() => exp("json")}><Icon name="download" />JSON</button><button className="btn btn-secondary sm" disabled={!res || busy} onClick={() => exp("csv")}><Icon name="download" />CSV</button></div></div>
      <div className="c-body scroll" style={{ minHeight: 0 }}>
        {err ? <p role="alert" style={{ color: "var(--bad-ink)" }}>{err}</p> : res ? <RopaRegister activities={res.activities} intro={res.note} /> : <Skeleton />}
      </div>
    </div>
  );
}

type PackageEntry = svc.PlatformAuditEntry;
const PACKAGE_ACTION = "evidence.package.generated";
/** An evidence package of whole UTC days, and the packages made so far (the platform log's own evidence.package.generated entries). */
export function ApiPackageView({ tabs }: { tabs: React.ReactNode }) {
  const v = useData(); const L = useLayer(); const [today] = useState(() => isoDay(Date.now()));
  const [from, setFrom] = useState(() => isoDay(Date.now() - 29 * 86400_000)); const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(""); const [made, setMade] = useState<{ id: string; entries: number; sha: string } | null>(null);
  const [list, setList] = useState<PackageEntry[] | null>(null); const [listErr, setListErr] = useState("");
  const load = useCallback(() => svc.platformAudit({ action: PACKAGE_ACTION }).then((x) => { setList(x.entries); setListErr(""); }, (e) => setListErr(apiMessage(e, "Could not load the packages"))), []);
  useEffect(() => { void load(); }, [v, load]);
  const go = async () => {
    setBusy(true); setErr("");
    try {
      const p = await svc.platformPackage(from, to);
      const ok = downloadText(safeFileName(p.fileName), p.content, "application/json;charset=utf-8");
      setMade({ id: p.id, entries: p.entries, sha: p.entriesSha256 });
      L.toast(ok ? `Evidence package ${p.id} generated (recorded in the platform log)` : "Download is not available in this browser", ok);
      void load();
    } catch (e) { setErr(apiMessage(e, "Could not generate the evidence package")); }
    finally { setBusy(false); }
  };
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
          <p className="field help" style={{ margin: "0 0 10px" }} id="alp-help">Every platform log entry of these days (oldest first), the RoPA register, the SHA-256 of each, and the chain&apos;s verification and head, as one JSON file for an auditor. The package is recorded in the platform log with your name, the range, the number of entries and both digests. It is not signed: keep the chain head, and the daily signed checkpoint covers it from the next day.</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
            <div className="field" style={{ margin: 0 }}><label htmlFor="alp-from">First day (UTC)</label><input className="input num" id="alp-from" type="date" value={from} max={to} onChange={(e) => { setFrom(e.target.value); setErr(""); }} aria-describedby="alp-help alp-err" /></div>
            <div className="field" style={{ margin: 0 }}><label htmlFor="alp-to">Last day (UTC)</label><input className="input num" id="alp-to" type="date" value={to} min={from} max={today} onChange={(e) => { setTo(e.target.value); setErr(""); }} aria-describedby="alp-help alp-err" /></div>
            <button className="btn btn-primary" disabled={busy || !from || !to || from > to} onClick={go}><Icon name="download" />Generate and download package</button>
          </div>
          <p className="field help" id="alp-err" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
          {made ? <p className="field help" role="status" style={{ color: "var(--ok-ink)", overflowWrap: "anywhere" }}><Icon name="check" /> {made.id}: {made.entries} entr{made.entries === 1 ? "y" : "ies"}; entries SHA-256 <span className="num">{made.sha}</span></p> : null}
        </div>
        <div>
          <div className="sectitle">Packages generated</div>
          {listErr ? <p role="alert" style={{ color: "var(--bad-ink)" }}>{listErr}</p>
            : !list ? <Skeleton />
            : list.length ? <DataTable<PackageEntry> id="platform-packages-api" label="Evidence packages generated" rows={list} rowKey={(e) => String(e.seq)} columns={cols} searchText={(e) => `${e.actor} ${e.target}`} onOpen={open} />
            : <Empty icon="download" title="No packages yet">Generate a package to give an auditor a range of the platform log with the RoPA register.</Empty>}
        </div>
      </div>
    </div>
  );
}
