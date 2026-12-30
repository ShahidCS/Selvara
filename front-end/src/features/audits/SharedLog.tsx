import { useState } from "react";
import { useRecordField } from "@/hooks/useRecordField";
import { Chip, DataTable, Icon, When, type DTColumn } from "@/components/ui";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { entryInstant } from "@/lib/audit";
import { isoDay } from "@/lib/grcSod";
import { LOG_WITHHELD } from "@/lib/engagementWork";
import { logPeriodBlock } from "@/lib/rulesWs";
import { bumpData } from "@/lib/store";
import * as svc from "@/services/audits";
import { attempt } from "./util";

/* GAP-071: one period of the company audit log, shared with an engagement's External Auditor. A Company Admin chooses the period (nothing of
   the log is shared by granting access alone); the auditor reads the entries made in it while their access is live, a page at a time. Each
   page they read is recorded, so nothing is read until they ask. The server checks every rule again. */
/* eslint-disable @typescript-eslint/no-explicit-any */

const LOG_NOTE = "The auditor reads only entries made in this period, only while their access is live, and never entries that name another engagement. They do not read who decided a control exception, or why. Each page they read is recorded in the audit log.";
const periodChip = (p: svc.LogShare | null) => (p ? <Chip cls="info" icon="check">{`Shared: ${p.from} to ${p.to}`}</Chip> : <Chip cls="neutral" icon="dot">Not shared</Chip>);

/** Management's view: the period shared, and for a Company Admin the dates to share (or change) and Stop sharing. */
export function LogShareSection({ L, a, editable }: { L: LayerApi; a: any; editable: boolean }) {
  const p = svc.logShareOf(a); const roleWhy = svc.whyCannotShareLog(); const canShare = editable && !roleWhy;
  const [from, setFrom, fromSaved] = useRecordField(a, p?.from ?? ""); const [to, setTo, toSaved] = useRecordField(a, p?.to ?? "");
  const why = from && to ? logPeriodBlock(from, to, isoDay()) : "Choose the first and last day of the period.";
  const same = !!p && p.from === from && p.to === to;
  const share = () => attempt(L, async () => { await svc.setLogShare(a.id, { from, to }); L.toast(`Audit log ${from} to ${to} shared with the auditor`); fromSaved(); toSaved(); bumpData(); });
  const stop = () => attempt(L, async () => { await svc.setLogShare(a.id, null); L.toast("The audit log is no longer shared"); fromSaved(""); toSaved(""); bumpData(); });
  return (
    <section aria-labelledby="sh-h-log" style={{ marginBottom: 18 }}>
      <div className="sectitle" id="sh-h-log" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>Audit log {periodChip(p)}</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>{p ? `Shared by ${p.by} on ${p.at}. ` : "None of the company audit log is shared with this engagement. "}{LOG_NOTE}</p>
      {canShare ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end", margin: "0 0 6px" }}>
          <div className="field" style={{ margin: 0, flex: "1 1 150px" }}><label htmlFor="sh-log-from">First day</label>
            <input className="input" id="sh-log-from" type="date" max={isoDay()} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field" style={{ margin: 0, flex: "1 1 150px" }}><label htmlFor="sh-log-to">Last day</label>
            <input className="input" id="sh-log-to" type="date" min={from || undefined} value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <button className="btn btn-secondary sm" disabled={!!why || same} onClick={share}><Icon name="check" />{p ? "Share this period instead" : "Share audit log"}</button>
          {p ? <button className="btn btn-ghost sm" onClick={stop}><Icon name="x" />Stop sharing</button> : null}
        </div>
      ) : null}
      {canShare && from && to && why ? <p className="field help" role="note" style={{ margin: 0 }}><Icon name="alert" /> {why}</p> : null}
      {editable && roleWhy ? <p className="field help" style={{ margin: 0 }}>Only a Company Admin shares the audit log: they are the ones who read it.</p> : null}
    </section>
  );
}

/** The auditor's view: the shared period, read a page at a time on request (each page read is recorded). */
export function AuditorLogSection({ L, a }: { L: LayerApi; a: any }) {
  const p = svc.logShareOf(a); const why = svc.whyCannotReadSharedLog(a);
  const [rows, setRows] = useState<svc.SharedLogEntry[] | null>(null); const [next, setNext] = useState<number | null>(null); const [busy, setBusy] = useState(false);
  const load = (before: number | null) => attempt(L, async () => {
    setBusy(true);
    try { const pg = await svc.readSharedLog(a.id, before); setRows((r) => (before == null ? pg.entries : [...(r ?? []), ...pg.entries])); setNext(pg.next); }
    finally { setBusy(false); }
  });
  const cols: DTColumn<svc.SharedLogEntry>[] = [
    { key: "seq", header: "#", value: (l) => l.seq, render: (l) => <span className="num" style={{ color: "var(--muted)" }}>{l.seq}</span> },
    { key: "at", header: "Timestamp", value: (l) => l.at, render: (l) => <span className="num" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}><When at={entryInstant(l)} /></span> },
    { key: "cat", header: "Category", value: (l) => l.cat, render: (l) => <Chip cls="neutral">{l.cat}</Chip> },
    { key: "actor", header: "Actor", value: (l) => (l.onBehalfOf ? `${l.actor} on behalf of ${l.onBehalfOf}` : l.actor), locked: true,
      render: (l) => <span className="strong" style={{ whiteSpace: "nowrap" }}>{l.actor}{l.onBehalfOf ? <span className="act-behalf"> on behalf of <b>{l.onBehalfOf}</b></span> : null}</span> },
    { key: "action", header: "Action", value: (l) => l.action, render: (l) => <span className="num">{l.action}</span> },
    { key: "target", header: "Target", value: (l) => l.target, render: (l) => <span style={{ display: "block", minWidth: 160, maxWidth: 320 }}>{l.target}</span> },
    { key: "hash", header: "Hash", value: (l) => l.hash, render: (l) => <span className="num" title={l.hash} style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{l.hash.length > 12 ? l.hash.slice(0, 12) + "…" : l.hash}</span> },
  ];
  return (
    <section aria-labelledby="sh-h-log" style={{ marginBottom: 18 }}>
      <div className="sectitle" id="sh-h-log" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>Audit log {periodChip(p)}</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>{p ? `Entries made from ${p.from} to ${p.to}, shared by ${p.by}. Entries that name another engagement are left out. ${LOG_WITHHELD} Each page you read is recorded in the company's audit log.` : "Management has not shared any of the audit log with this engagement."}</p>
      {p && rows === null ? <button className="btn btn-secondary sm" disabled={!!why || busy} title={why || undefined} onClick={() => load(null)}><Icon name="audits" />Show audit log entries</button> : null}
      {rows !== null ? (
        <>
          <DataTable<svc.SharedLogEntry> id="audit-shared-log" label={`Audit log, ${p?.from ?? ""} to ${p?.to ?? ""}`} rows={rows} rowKey={(l) => String(l.seq)} columns={cols}
            searchText={(l) => `${l.actor} ${l.onBehalfOf ?? ""} ${l.action} ${l.target} ${l.cat}`} emptyText="No entries in this period yet." />
          {next !== null ? <button className="btn btn-secondary sm" style={{ marginTop: 8 }} disabled={busy} onClick={() => load(next)}><Icon name="clock" />Show older entries</button> : null}
        </>
      ) : null}
    </section>
  );
}
