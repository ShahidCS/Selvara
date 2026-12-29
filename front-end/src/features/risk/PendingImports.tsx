/* "Pending imports" panel (Register tab): imports that would update existing risks wait here for a second admin (four-eyes, docs/security/SOD_MATRIX.md).
 * Everyone who can edit risks sees the list; only an eligible approver (admin, not the importer) can use Approve / Reject. The approver and
 * the importer can open Review changes: what approving does, field by field (owner decision 2026-12-06, item 5; ImportDiffView). */
import { useState } from "react";
import { Chip, Icon } from "@/components/ui";
import { useLayer } from "@/components/shell/LayerProvider";
import { approvals } from "@/lib/approvals";
import { decisionWhy } from "@/lib/decisionWhy";
import { riskCanEdit } from "@/lib/risk";
import { bumpData, useApp, useData } from "@/lib/store";
import { hasRole, isMe } from "@/lib/sod";
import { IMPORT_KIND, waitingNote, decideRiskImport, noOwnerNote, withdrawRiskImport } from "@/features/risk/services/riskImport";
import ImportDiffView from "./ImportDiffView";
import { attemptR } from "./util";

export default function PendingImports() {
  useData();
  const L = useLayer();
  const role = useApp((s) => s.role);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const list = approvals.get().list.filter((a) => a.kind === IMPORT_KIND && a.status === "Pending");
  if (!list.length || !(riskCanEdit(role) || hasRole(role, "admin"))) return null;
  const decide = (id: string, d: "approve" | "reject") => attemptR(L, async () => {
    const res = await decideRiskImport(id, d, reasons[id] || "");
    if (d === "approve") L.toast("Import approved: " + res.nNew + " new and " + res.nUpd + " updated risk" + (res.nNew + res.nUpd !== 1 ? "s" : "") + noOwnerNote(res.nNoOwner) + waitingNote(res.nWaiting), res.nNoOwner || res.nWaiting ? "info" : undefined);
    else L.toast("Import rejected. No risk was changed.");
    setReasons((p) => ({ ...p, [id]: "" })); bumpData();
  });
  const wd = (id: string) => attemptR(L, async () => { await withdrawRiskImport(id); L.toast("Import withdrawn. No risk was changed."); bumpData(); });
  return (
    <section className="card" aria-label="Pending imports"><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <h3 style={{ margin: 0 }}>Pending imports</h3>
      <p className="sub" style={{ margin: 0 }}>These files would update existing risks. Nothing changes until an admin other than the importer approves.</p>
      {list.map((a) => {
        const why = decisionWhy(a); const p = a.payload as { nNew: number; nUpd: number; ids?: string[] };
        const mine = isMe(a.requestedBy);
        const shown = !!open[a.id]; const diffId = `imp-diff-${a.id.replace(/[^A-Za-z0-9_-]/g, "")}`;
        return (
          <div key={a.id} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
              <span className="strong">{a.title}</span><Chip cls="warn" icon="clock">Awaiting approval</Chip>
            </div>
            <div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{a.id} · imported by {a.requestedBy} · {p.nUpd} update{p.nUpd !== 1 ? "s" : ""}, {p.nNew} new{p.ids ? " · " + p.ids.slice(0, 8).join(", ") + (p.ids.length > 8 ? " …" : "") : ""}</div>
            {/* the server decides who may read the changes (an admin who could decide it, or its importer); the button only follows that rule */}
            {!why || mine ? (
              <div>
                <button type="button" className="btn btn-ghost sm" aria-expanded={shown} aria-controls={shown ? diffId : undefined} onClick={() => setOpen((x) => ({ ...x, [a.id]: !shown }))}>
                  <Icon name={shown ? "chevd" : "chevron"} />{shown ? "Hide changes" : "Review changes"}</button>
              </div>
            ) : null}
            {shown ? <div id={diffId}><ImportDiffView id={a.id} /></div> : null}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
              <label className="field" style={{ flex: "1 1 220px", margin: 0 }}><span className="flab">Reason (at least 10 characters)</span>
                <input className="input" maxLength={300} disabled={!!why} value={reasons[a.id] || ""} onChange={(e) => setReasons((x) => ({ ...x, [a.id]: e.target.value }))} /></label>
              <button className="btn btn-primary btn-decide sm" disabled={!!why} title={why || undefined} onClick={() => decide(a.id, "approve")}>Approve</button>
              <button className="btn btn-secondary sm" disabled={!!why} title={why || undefined} onClick={() => decide(a.id, "reject")}>Reject</button>
              {mine ? <button className="btn btn-ghost sm" onClick={() => wd(a.id)}>Withdraw</button> : null}
            </div>
            {why ? <div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{why}</div> : null}
          </div>
        );
      })}
    </div></section>
  );
}
