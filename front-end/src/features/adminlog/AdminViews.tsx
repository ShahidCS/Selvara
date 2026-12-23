import { useState } from "react";
import { Chip, Empty, Icon, Segmented, StatusChip, Table } from "@/components/ui";
import { LayerFoot } from "@/components/shell/LayerProvider";
import { PendingApprovals } from "@/components/kit/admin/PendingApprovals";
import { useLayer } from "@/hooks/useLayer";
import { ADMIN_AUDIT, lastHash } from "@/lib/adminAudit";
import { fmtUtc, sodMessage } from "@/lib/elevation";
import { REASON_MIN } from "@/lib/rules";
import { DEMO_HASH_NOTE, EXPORT_KIND, decideExport, downloadExport, exportsRegister, linkOk, myExports, requestExport, withdrawExport,
  type AlogFilter, type ExportFormat, type ExportItem, type ExportWhat } from "@/features/adminlog/services/adminlog";
import { CHECKPOINT_DEMO_NOTE } from "@/lib/auditCheckpoint";

/** Prototype: alogChain. Entry rows show a per-link Sealed/Broken chip (hash AND predecessor link). Text only. */
export function AdminChainView({ ok, onVerify, can }: { ok: boolean; onVerify: () => void; can: boolean }) {
  return (
    <div style={{ padding: 16 }}>
      <div className="card" style={{ boxShadow: "none", background: ok ? "var(--ok-bg)" : "var(--bad-bg)", borderColor: "transparent", marginBottom: 14 }}>
        <div className="c-body" style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <Icon name={ok ? "check" : "alert"} style={{ color: ok ? "var(--ok-ink)" : "var(--bad-ink)", flex: "none" }} />
          <div style={{ flex: "1 1 240px", minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: "var(--type-title-lg-size)", color: ok ? "var(--ok-ink)" : "var(--bad-ink)" }} role="status">{ok ? "Chain intact" : "Chain broken — tampering detected"}</div>
            <div style={{ fontSize: "var(--type-body-sm-size)", color: "var(--ink-2)" }}>{ADMIN_AUDIT.length} entries sealed. Anchored head: <span className="num">{lastHash()}</span></div>
          </div>
          <button className="btn btn-primary sm" disabled={!can} onClick={onVerify}><Icon name="check" />Verify chain</button>
        </div>
      </div>
      <p className="field help" style={{ margin: "0 0 14px" }}>{DEMO_HASH_NOTE}</p>
      <p className="field help" role="note" style={{ margin: "0 0 14px", display: "flex", gap: 6 }}><Icon name="help" />{CHECKPOINT_DEMO_NOTE}</p>
      <div className="sectitle">How the chain of evidence works</div>
      <ul style={{ margin: "0 0 14px", paddingLeft: 18, lineHeight: "var(--type-leading-list)", color: "var(--ink-2)", maxWidth: "72ch", fontSize: "var(--type-body-sm-size)" }}>
        <li>Each entry records the UTC time, the actor and role, the tenant, the action and object, the before and after state, the lawful basis, the data categories and the GDPR Article 30 processing activity it belongs to.</li>
        <li>The entry is sealed: its fields plus the previous entry&apos;s hash are hashed into this entry&apos;s hash, so any later edit or deletion breaks every hash after it.</li>
        <li>The log is append-only. Verifying walks the chain from the genesis hash to the anchored head and confirms every link.</li>
      </ul>
      <div className="sectitle">Chain links</div>
      <Table cols={[{ t: "#" }, { t: "Time (UTC)" }, { t: "Action" }, { t: "Prev hash" }, { t: "Entry hash" }, { t: "Link" }]} minw={760}>
        {ADMIN_AUDIT.map((l, i) => ({ l, i })).reverse().map(({ l, i }) => (
          <tr key={l.seq}>
            <td className="num" style={{ color: "var(--muted)" }}>{l.seq}</td><td className="num" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{l.at}</td><td className="num">{l.action}</td>
            <td className="num" style={{ color: "var(--muted)", fontSize: "var(--type-caption-size)" }}>{l.prev}</td><td className="num" style={{ fontSize: "var(--type-caption-size)" }}>{l.hash}</td>
            <td>{linkOk(l, i) ? <Chip cls="ok" icon="check">Sealed</Chip> : <Chip cls="bad" icon="x">Broken</Chip>}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

const SECOND_STEP = "A second elevated super admin approves it under Export requests (the request expires after 24 hours). You then download it there, once, within 24 hours of the approval. The request, the decision and the download are written to the admin log.";

/** Owner decision 2026-12-05: asks for an export with a reason; nothing is downloaded until a different elevated super admin approves it. */
export function AskExportForm({ what, filter, close }: { what: ExportWhat; filter?: AlogFilter; close: () => void }) {
  const L = useLayer(); const [format, setFormat] = useState<ExportFormat>("csv"); const [reason, setReason] = useState("");
  const short = reason.trim().length < REASON_MIN;
  const go = async () => {
    try { await requestExport(what, format, reason, filter); close(); L.toast("Export requested. It is under Export requests until a second super admin decides."); }
    catch (e) { L.toast(sodMessage(e, "Could not ask for the export"), false); }
  };
  return (
    <>
      <p className="field help" style={{ margin: "0 0 10px" }}>{what === "package" ? "A sealed package of the admin log and RoPA register with a hash manifest for auditors." : what === "ropa" ? "The RoPA register." : "The admin log entries."} {SECOND_STEP}</p>
      {what === "package" ? null : <div className="field"><Segmented<ExportFormat> label="Format" value={format} onChange={setFormat} options={[{ value: "csv", label: "CSV" }, { value: "json", label: "JSON" }]} /></div>}
      <div className="field"><label htmlFor="axReason">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="axReason" data-focus maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      {short ? <p className="field help" id="axWhy" style={{ margin: "10px 0 0" }}>Give a reason of at least {REASON_MIN} characters to ask.</p> : null}
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={short} aria-describedby={short ? "axWhy" : undefined} onClick={go}>Ask for approval</button></LayerFoot>
    </>
  );
}

/** Your export requests (download once within 24 hours of the approval; withdraw while pending) and every pending export request to decide. */
export function DemoExportRequestsView() {
  const L = useLayer(); const mine = myExports();
  const run = async (fn: () => Promise<unknown>, ok: string, fail: string) => { try { await fn(); L.toast(ok); } catch (e) { L.toast(sodMessage(e, fail), false); } };
  const state = (x: ExportItem) => x.download === "Ready" ? <Chip cls="ok" icon="download">Ready to download</Chip> : x.download === "Downloaded" ? <Chip cls="info" icon="check">Downloaded</Chip>
    : x.download === "Window ended" ? <Chip cls="warn" icon="clock">Window ended</Chip> : x.a.status === "Pending" ? <Chip cls="warn" icon="clock">Waiting for approval</Chip> : <StatusChip s={x.a.status} />;
  return (
    <div style={{ padding: 16 }}>
      <PendingApprovals prefix={EXPORT_KIND} title="Export requests to decide" run={async (id, ok, reason) => { await decideExport(id, ok, reason); }} withdraw={async (id) => { await withdrawExport(id); }} />
      <div className="sectitle" style={{ marginTop: 0 }}>Your exports</div>
      <p className="field help" style={{ margin: "0 0 10px" }}>Ask for an export from the Audit log, RoPA register or Evidence export tab. Once a second elevated super admin approves it, download it here: only you, once, within 24 hours of the approval. Ask again for another copy.</p>
      {mine.length ? (
        <Table cols={[{ t: "Export" }, { t: "Status" }, { t: "Approved by" }, { t: "Download until (UTC)" }, { t: "" }]}>
          {mine.map((x) => (
            <tr key={x.a.id}>
              <td><div className="strong">{x.a.title}</div><div className="meta num">{x.a.id}</div></td><td>{state(x)}</td><td>{x.approvedBy ?? "-"}</td><td className="num">{x.until ? fmtUtc(x.until) : "-"}</td>
              <td className="r" style={{ whiteSpace: "nowrap" }}>
                {x.download === "Ready" ? <button className="btn btn-primary sm" aria-label={`Download ${x.a.id}`} onClick={() => run(() => downloadExport(x.a.id), "Downloaded (written to the admin log). This export cannot be downloaded again.", "Could not download the export")}><Icon name="download" />Download</button>
                  : x.a.status === "Pending" ? <button className="btn btn-ghost sm" aria-label={`Withdraw ${x.a.id}`} onClick={() => run(() => withdrawExport(x.a.id), "Request withdrawn", "Could not withdraw the request")}><Icon name="x" />Withdraw</button> : null}
              </td>
            </tr>
          ))}
        </Table>
      ) : <Empty icon="download" title="No exports asked for yet">Your export requests and their downloads appear here.</Empty>}
    </div>
  );
}

/** Prototype: alogExportsView. "SHA-256" relabelled to the real (demo FNV-1a) digest. */
export function AdminExportsView({ onGenerate, can }: { onGenerate: () => void; can: boolean }) {
  const ex = exportsRegister();
  return (
    <div style={{ padding: 16 }}>
      <div className="card" style={{ boxShadow: "none", marginBottom: 14 }}><div className="c-body">
        <div className="sectitle" style={{ marginTop: 0 }}>Evidence export package</div>
        <p className="field help" style={{ margin: "0 0 10px" }}>A sealed package of the audit log and RoPA register with a hash manifest for auditors. Append-only; each package is recorded in the exports register when it is downloaded. Demo digest (FNV-1a), not SHA-256 or a signature: a real package must be signed server-side. {SECOND_STEP}</p>
        <button className="btn btn-primary sm" disabled={!can} onClick={onGenerate}><Icon name="download" />Ask for a package</button>
      </div></div>
      <div className="sectitle">Exports register</div>
      {ex.length ? (
        <Table cols={[{ t: "Package" }, { t: "Generated (UTC)" }, { t: "By" }, { t: "Entries" }, { t: "Package hash (demo)" }]}>
          {ex.slice().reverse().map((e) => (
            <tr key={e.id}><td className="strong num">{e.id}</td><td className="num" style={{ color: "var(--muted)" }}>{e.at}</td><td>{e.by}</td><td className="num">{e.entries}</td><td className="num" style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{e.sha}</td></tr>
          ))}
        </Table>
      ) : <Empty icon="download" title="No packages yet">Generate a package to seal the current log and RoPA register for an auditor.</Empty>}
    </div>
  );
}
