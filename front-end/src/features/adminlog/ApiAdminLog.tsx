import { useEffect, useState } from "react";
import { Chip, DataTable, Icon, Page, type DTColumn, Skeleton, IconAction } from "@/components/ui";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { EXPECTED_HEAD_FORMAT, anchorText, chainText, parseExpectedHead } from "@/lib/auditHead";
import { useData, useModState } from "@/lib/store";
import * as svc from "@/services/platform";
import { CheckpointList, VerifyCheckpoint } from "./Checkpoints";
import { API_VIEWS, ApiExportsView, ApiPackageView, ApiRopaView, AskExport, ViewTabs, isoDay } from "./ApiAdminViews";

/* Audit Logs (Admin Console) in production (slice 3a): the platform's own entries (no company), newest first, with the database's SHA-256 chain checked
   on every load. Each company's own log stays in that company's workspace. GAP-083 (Low batch 3b): the whole history, 300 entries a page with
   older pages on request, optionally for a range of days; the RoPA register and the evidence package are the server's too (ApiAdminViews.tsx).
   GAP-082 and owner decision 2026-12-05: an export of the log (every entry of the chosen days, not only the newest shown here) is a request a
   second elevated super admin approves; the requester downloads it under Export requests. */

/** GAP-069: checks the platform chain against the head an earlier export recorded (its last line). */
function CheckHeadForm({ close }: { close: () => void }) {
  const L = useLayer(); const [n, setN] = useState(""); const [hash, setHash] = useState("");
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(""); const [out, setOut] = useState<string | null>(null); const [good, setGood] = useState(false);
  const go = async () => {
    const e = parseExpectedHead({ n, hash }); if (e === "invalid" || e === null) { setErr(EXPECTED_HEAD_FORMAT); return; }
    setBusy(true); setErr("");
    try {
      const r = await svc.verifyPlatformAudit(e);
      setGood(r.intact); setOut(`Chain ${chainText(r)}.${r.anchor ? ` The ${anchorText(r.anchor)}.` : ""}`);
      L.toast(r.intact ? "The exported head is still in the chain" : "Chain check FAILED", r.intact);
    } catch (x) { setErr(apiMessage(x, "Could not check the chain")); }
    finally { setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>Each export ends with the chain head it was taken from (entry number and hash). Enter them to check that the platform log still contains that entry with that hash. The check is recorded in the platform log.</p>
      <div className="field"><label htmlFor="alh-n">Entry number</label><input className="input num" id="alh-n" inputMode="numeric" autoComplete="off" value={n} onChange={(e) => { setN(e.target.value); setErr(""); setOut(null); }} aria-describedby="alh-err" /></div>
      <div className="field"><label htmlFor="alh-hash">Hash (SHA-256, 64 characters)</label><input className="input num" id="alh-hash" autoComplete="off" spellCheck={false} value={hash} onChange={(e) => { setHash(e.target.value); setErr(""); setOut(null); }} aria-describedby="alh-err" /></div>
      <p className="field help errmsg" id="alh-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      {out ? <p className="field help" role="status" style={{ display: "flex", gap: 6, color: good ? "var(--ok-ink)" : "var(--bad-ink)" }}><Icon name={good ? "check" : "alert"} />{out}</p> : null}
      <LayerFoot>
        <button className="btn btn-secondary" onClick={close}>Close</button>
        <button className="btn btn-primary" disabled={busy || !n || !hash} onClick={go}>Check</button>
      </LayerFoot>
    </>
  );
}

/** The platform log, a page at a time (newest first), for every day or a range of whole UTC days. */
function LogView({ tabs }: { tabs: React.ReactNode }) {
  const v = useData(); const L = useLayer(); const [today] = useState(() => isoDay(Date.now()));
  const [days, setDays] = useState({ from: "", to: "" }); const [fromIn, setFromIn] = useState(""); const [toIn, setToIn] = useState("");
  const [rows, setRows] = useState<svc.PlatformAuditEntry[] | null>(null); const [next, setNext] = useState<number | null>(null);
  const [chain, setChain] = useState<{ verified: boolean; firstBad: number | null } | null>(null); const [err, setErr] = useState(""); const [more, setMore] = useState(false);
  useEffect(() => {
    let on = true;
    svc.platformAudit(days).then((x) => { if (!on) return; setRows(x.entries); setNext(x.next); setChain({ verified: !!x.verified, firstBad: x.firstBad ?? null }); setErr(""); },
      (e) => { if (on) setErr(apiMessage(e, "Could not load the audit log")); });
    return () => { on = false; };
  }, [v, days]);
  /** Other days: the list starts again from their newest entry (the skeleton shows until it arrives). */
  const show = (d: { from: string; to: string }) => { setRows(null); setNext(null); setErr(""); setDays(d); };
  const older = async () => {
    if (next === null) return; setMore(true);
    try { const x = await svc.platformAudit({ ...days, before: next }); setRows((r) => [...(r ?? []), ...x.entries]); setNext(x.next); }
    catch (e) { L.toast(apiMessage(e, "Could not load older entries"), false); }
    finally { setMore(false); }
  };
  const bad = !!fromIn && !!toIn && fromIn > toIn;
  const cols: DTColumn<svc.PlatformAuditEntry>[] = [
    { key: "at", header: "When", value: (e) => e.at, render: (e) => <span className="num">{utcMin(e.at)}</span> },
    { key: "actor", header: "Actor", value: (e) => e.actor, locked: true, render: (e) => <span className="strong">{e.actor}</span> },
    { key: "action", header: "Action", value: (e) => e.action, render: (e) => <span className="num">{e.action}</span> },
    { key: "target", header: "Detail", value: (e) => e.target, render: (e) => e.target },
    { key: "ip", header: "Address", value: (e) => e.ip, defaultHidden: true, render: (e) => <span className="num">{e.ip}</span> },
    { key: "chain", header: "Chain", value: (e) => e.chainN ?? 0, defaultHidden: true, render: (e) => <span className="num">{e.chainN ?? "—"}</span> },
  ];
  const shown = rows?.length ?? 0; const ranged = !!(days.from || days.to);
  return (
    <div className="card" data-tour="adminlog-table">
      <div className="c-head" style={{ flexWrap: "wrap", gap: 8 }}>{tabs}<div className="r" style={{ flexWrap: "wrap" }} data-tour={chain ? "adminlog-chain" : undefined}>{chain ? (chain.verified ? <Chip cls="ok" icon="check">Chain verified</Chip> : <Chip cls="bad" icon="alert">{`Chain broken at entry ${chain.firstBad}`}</Chip>) : null}
        <button className="btn btn-secondary sm" onClick={() => L.openModal("Check against an export", (close) => <CheckHeadForm close={close} />)}><Icon name="check" />Check an export</button>
        <button className="btn btn-secondary sm" data-tour="adminlog-checkpoints" onClick={() => L.openModal("Signed checkpoints", (close) => <CheckpointList close={close} />, undefined, { wide: true })}><Icon name="shieldcheck" />Checkpoints</button>
        <button className="btn btn-secondary sm" onClick={() => L.openModal("Verify a checkpoint", (close) => <VerifyCheckpoint close={close} />, undefined, { wide: true })}><Icon name="shieldcheck" />Verify a checkpoint</button>
        <IconAction icon="download" label="Ask for an export" sm tour="adminlog-export" onClick={() => L.openModal("Ask to export the platform log", (close) => <AskExport what="log" close={close} />)} /></div></div>
      <form style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end", padding: "10px 16px", borderBottom: "1px solid var(--line)" }} onSubmit={(e) => { e.preventDefault(); if (!bad) show({ from: fromIn, to: toIn }); }} aria-label="Days shown">
        <div className="field" style={{ margin: 0 }}><label htmlFor="all-from">First day (UTC)</label><input className="input num" id="all-from" type="date" value={fromIn} max={toIn || today} onChange={(e) => setFromIn(e.target.value)} aria-describedby="all-help" /></div>
        <div className="field" style={{ margin: 0 }}><label htmlFor="all-to">Last day (UTC)</label><input className="input num" id="all-to" type="date" value={toIn} min={fromIn || undefined} max={today} onChange={(e) => setToIn(e.target.value)} aria-describedby="all-help" /></div>
        <button className="btn btn-secondary sm" type="submit" disabled={bad}>Show</button>
        {ranged ? <button className="btn btn-ghost sm" type="button" onClick={() => { setFromIn(""); setToIn(""); show({ from: "", to: "" }); }}>All days</button> : null}
        <p className="field help" id="all-help" role="status" style={{ margin: 0, flex: "1 1 240px" }}>{bad ? "The first day must be on or before the last day." : rows ? `${shown} entr${shown === 1 ? "y" : "ies"} shown, newest first${ranged ? `, ${days.from || "the start"} to ${days.to || "today"} (UTC)` : ", all days"}${next !== null ? "; older entries below" : ""}. Search and filters apply to the entries shown.` : ""}</p>
      </form>
      <div className="c-body flush scroll" style={{ padding: 0 }}>
        {err ? <p className="errmsg errmsg-inherit" role="alert" style={{ padding: 12 }}><Icon name="alert" /><span>{err}</span></p> : null}
        {rows ? <DataTable<svc.PlatformAuditEntry> id="platform-audit-api" label="Platform audit log" rows={rows} rowKey={(e) => String(e.seq)} columns={cols} searchText={(e) => `${e.actor} ${e.action} ${e.target}`}
          filters={[{ key: "action", label: "Action", options: Array.from(new Set(rows.map((e) => e.action.split(".").slice(0, 2).join(".")))).sort(), get: (e) => e.action.split(".").slice(0, 2).join(".") }]} />
          : err ? null : <Skeleton />}
        {rows && next !== null ? <div style={{ padding: 12, display: "flex", justifyContent: "center" }}><button className="btn btn-secondary sm" disabled={more} onClick={older}>Load older entries</button></div> : null}
      </div>
    </div>
  );
}

export function ApiAdminLog() {
  const [v, setV] = useModState<string>("adminlog.view", "log");
  const view = API_VIEWS.some((x) => x[0] === v) ? v : "log"; const tabs = <ViewTabs view={view} setView={setV} />;
  return (
    <Page mod="adminlog" sub="Platform actions: sign-ins of platform staff, elevations, company requests and decisions.">
      {view === "ropa" ? <ApiRopaView tabs={tabs} /> : view === "exp" ? <ApiPackageView tabs={tabs} /> : view === "req" ? <ApiExportsView tabs={tabs} /> : <LogView tabs={tabs} />}
    </Page>
  );
}
