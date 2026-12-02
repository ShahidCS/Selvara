import { useEffect, useState } from "react";
import { Chip, DataTable, Icon, Skeleton, StatusChip } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { EXPORT_ROLE_LABEL, exportChange, rolesText } from "@/lib/exportPolicy";
import { stepUpChange, stepUpLabels } from "@/lib/exportDatasets";
import { REASON_MIN } from "@/lib/rules";
import { useData } from "@/lib/store";
import * as svc from "@/services/exports";

/* WS3 (owner decision D8): who may export each module's tables, in Team & Rules. A company admin always may. Removing a role applies at once
   (and is recorded); adding one waits for a second company admin's approval, never the requester's. Phase 3c-1 (owner decision D1 of phase 3):
   which exports also need a fresh code from an authenticator app or a passkey at export time is the company's choice here too: adding an
   export to the list applies at once, taking one off waits for a second company admin. The server decides every export from the setting. */
export function ExportPermissions({ manage }: { manage: boolean }) {
  const v = useData(); const L = useLayer();
  const [cur, setCur] = useState<svc.ExportSettingsView | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.getExportSettings().then((x) => { if (on) { setCur(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the export permissions")); }); return () => { on = false; }; }, [v]);
  if (err) return <p role="alert" style={{ color: "var(--bad-ink)" }}>{err}</p>;
  if (!cur) return <Skeleton />;
  const pending = cur.requests.filter((r) => r.status === "Pending" && r.kind === "widen");
  const relaxWaiting = cur.requests.some((r) => r.status === "Pending" && r.kind === "relax");
  return (
    <div data-testid="export-permissions">
      <div className="sectitle" style={{ marginTop: 0 }}>Export permissions</div>
      <p className="field help" style={{ margin: "0 0 12px" }}>Who may use Export on each module&apos;s tables. Company admins always can. Removing a role applies at once; adding one needs a second company admin&apos;s approval. The exports chosen under Step-up before export also ask for a code from the person&apos;s authenticator app or a passkey. Every export is recorded in the audit log.</p>
      <DataTable<svc.ExportModuleRow> id="export-permissions" label="Export permissions" rows={cur.modules} rowKey={(m) => m.id} sizes={[25]} columns={[
        { key: "name", header: "Module", locked: true, value: (m) => m.label, render: (m) => <span className="strong">{m.label}</span> },
        { key: "roles", header: "May export", value: (m) => rolesText(m.roles), render: (m) => <>{rolesText(m.roles)}{pending.some((r) => r.module === m.id) ? <> <Chip cls="warn" icon="clock">Widening waits for approval</Chip></> : null}</> },
        ...(manage ? [{ key: "act", header: "Actions", render: (m: svc.ExportModuleRow) => <button type="button" className="btn btn-ghost sm" aria-label={`Change who may export ${m.label}`} onClick={() => L.openModal(`Who may export ${m.label}`, (close) => <EditRoles m={m} close={close} />)}><Icon name="edit" />Change</button> }] : []),
      ]} />
      <div className="sectitle" style={{ marginTop: 20 }}>Step-up before export</div>
      <p className="field help" style={{ margin: "0 0 12px" }}>These exports ask for a fresh code from the person&apos;s authenticator app or a passkey, every time. By default: personal data and the workspace&apos;s own configuration. Adding an export applies at once; taking one off needs a second company admin&apos;s approval.</p>
      <DataTable<svc.StepUpRow> id="export-step-up" label="Step-up before export" rows={cur.stepUp} rowKey={(x) => x.id} sizes={[25, 50]} searchText={(x) => `${x.label} ${x.moduleLabel}`}
        tabs={[{ key: "on", label: "Step-up needed", match: (x: svc.StepUpRow) => x.on }, { key: "off", label: "No step-up", match: (x: svc.StepUpRow) => !x.on }]}
        columns={[
          { key: "label", header: "Export", locked: true, value: (x) => x.label, render: (x) => <span className="strong">{x.label}</span> },
          { key: "module", header: "Module", value: (x) => x.moduleLabel, render: (x) => x.moduleLabel },
          { key: "on", header: "Step-up", value: (x) => (x.on ? "Needed" : "Not needed"), render: (x) => (x.on ? <Chip cls="ok" icon="shieldcheck">Needed</Chip> : <Chip cls="neutral" icon="dot">Not needed</Chip>) },
          { key: "def", header: "Default", value: (x) => (x.byDefault ? "Needed" : "Not needed"), render: (x) => (x.byDefault ? "Needed" : "Not needed") },
        ]} />
      {manage ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
          <button type="button" className="btn btn-secondary sm" onClick={() => L.openModal("Exports that need a step-up", (close) => <EditStepUp rows={cur.stepUp} close={close} />)}><Icon name="edit" />Change step-up list</button>
          {relaxWaiting ? <Chip cls="warn" icon="clock">Taking exports off waits for approval</Chip> : null}
        </div>
      ) : null}
      <div className="sectitle" style={{ marginTop: 20 }}>Requests for a second company admin</div>
      {cur.requests.length ? (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 8 }}>
          {cur.requests.map((r) => (
            <li key={r.id} className="card" style={{ boxShadow: "none", padding: 10, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ flex: "1 1 260px" }}><strong>{r.title}</strong><span className="field help" style={{ display: "block", margin: 0 }}>Requested by {r.requestedBy} on {utcMin(r.createdAt)}</span></span>
              {r.status === "Pending" ? <Chip cls="warn" icon="clock">Pending</Chip> : <StatusChip s={r.status} />}
              {r.status === "Pending" && manage ? (r.mine
                ? <button type="button" className="btn btn-ghost sm" aria-label={`Withdraw: ${r.title}`} onClick={async () => { try { await svc.decideExportRequest(r.id, "withdraw"); L.toast("Request withdrawn"); } catch (e) { L.toast(apiMessage(e, "Could not withdraw the request"), false); } }}><Icon name="x" />Withdraw</button>
                : r.block ? <span className="field help" style={{ margin: 0 }}>{r.block}</span>
                : <span className="btngrp">
                    <button type="button" className="btn btn-secondary sm" aria-label={`Approve: ${r.title}`} onClick={() => L.openModal("Approve request", (close) => <Decide r={r} decision="approve" close={close} />)}><Icon name="check" />Approve</button>
                    <button type="button" className="btn btn-ghost sm" aria-label={`Reject: ${r.title}`} onClick={() => L.openModal("Reject request", (close) => <Decide r={r} decision="reject" close={close} />)}><Icon name="x" />Reject</button>
                  </span>) : null}
            </li>
          ))}
        </ul>
      ) : <p className="field help" style={{ margin: 0 }}>No requests yet. A request to let another role export, or to take exports off the step-up list, appears here for a second company admin.</p>}
    </div>
  );
}

function EditRoles({ m, close }: { m: svc.ExportModuleRow; close: () => void }) {
  const L = useLayer();
  const [roles, setRoles] = useState<string[]>(m.roles); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const { added, removed } = exportChange(m.roles, roles);
  const save = async () => {
    if (busy) return;
    if (!added.length && !removed.length) { setErr("Nothing changed."); return; }
    if (added.length && reason.trim().length < REASON_MIN) { setErr(`Adding a role needs a reason of at least ${REASON_MIN} characters (a second company admin reads it).`); return; }
    setBusy(true);
    try {
      const out = await svc.setExportRoles(m.id, roles, reason.trim()); close();
      L.toast(out.pending ? `Sent for approval: a second company admin decides${removed.length ? "; the removal applies now" : ""}` : `${m.label}: ${rolesText(out.roles)} may export`);
    } catch (e) { setErr(apiMessage(e, "Could not change who may export")); setBusy(false); }
  };
  return (
    <div>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="field help" style={{ marginBottom: 8 }}>Roles that may export {m.label}. Default: {rolesText(m.defaults)}.</legend>
        {m.choices.map((r) => (
          <label key={r} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
            <input type="checkbox" checked={r === "admin" || roles.includes(r)} disabled={r === "admin"} onChange={(e) => { setErr(""); setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r)); }} />
            {EXPORT_ROLE_LABEL[r] ?? r}{r === "admin" ? <span className="field help" style={{ margin: 0 }}>(always)</span> : null}
          </label>
        ))}
      </fieldset>
      {added.length ? <div className="field"><label htmlFor="xp-reason">Why add {rolesText(added)}? (at least {REASON_MIN} characters)</label><textarea className="input" id="xp-reason" rows={2} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div> : null}
      <p className="field help" style={{ margin: "4px 0 0" }}>{added.length ? `Adding ${rolesText(added)} waits for a second company admin.` : ""}{removed.length ? ` Removing ${rolesText(removed)} applies at once.` : ""}</p>
      <p className="field help" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{added.length ? "Ask for approval" : "Save"}</button>
      </LayerFoot>
    </div>
  );
}

/** Phase 3c-1: the exports that need a step-up. Ticking applies at once; unticking needs a reason and a second company admin. */
function EditStepUp({ rows, close }: { rows: svc.StepUpRow[]; close: () => void }) {
  const L = useLayer();
  const from = rows.filter((x) => x.on).map((x) => x.id);
  const [on, setOn] = useState<string[]>(from); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const { added, removed } = stepUpChange(from, rows.filter((x) => on.includes(x.id)).map((x) => x.id));
  const groups = Array.from(new Set(rows.map((x) => x.moduleLabel)));
  const save = async () => {
    if (busy) return;
    if (!added.length && !removed.length) { setErr("Nothing changed."); return; }
    if (removed.length && reason.trim().length < REASON_MIN) { setErr(`Taking an export off needs a reason of at least ${REASON_MIN} characters (a second company admin reads it).`); return; }
    setBusy(true);
    try {
      const out = await svc.setStepUpList(rows.filter((x) => on.includes(x.id)).map((x) => x.id), reason.trim()); close();
      L.toast(out.pending ? `Sent for approval: a second company admin decides${added.length ? "; the additions apply now" : ""}` : `Step-up now needed for ${stepUpLabels(added)}`);
    } catch (e) { setErr(apiMessage(e, "Could not change the step-up list")); setBusy(false); }
  };
  return (
    <div>
      <fieldset style={{ border: 0, padding: 0, margin: 0, maxHeight: 360, overflow: "auto" }}>
        <legend className="field help" style={{ marginBottom: 8 }}>Exports that ask for a fresh code from an authenticator app or a passkey.</legend>
        {groups.map((g) => (
          <div key={g} style={{ marginBottom: 8 }}>
            <div className="sectitle" style={{ margin: "4px 0" }}>{g}</div>
            {rows.filter((x) => x.moduleLabel === g).map((x) => (
              <label key={x.id} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
                <input type="checkbox" checked={on.includes(x.id)} onChange={(e) => { setErr(""); setOn(e.target.checked ? [...on, x.id] : on.filter((y) => y !== x.id)); }} />
                {x.label}{x.byDefault ? <span className="field help" style={{ margin: 0 }}>(default)</span> : null}
              </label>
            ))}
          </div>
        ))}
      </fieldset>
      {removed.length ? <div className="field"><label htmlFor="su-reason">Why take {stepUpLabels(removed)} off? (at least {REASON_MIN} characters)</label><textarea className="input" id="su-reason" rows={2} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div> : null}
      <p className="field help" style={{ margin: "4px 0 0" }}>{added.length ? `Adding ${stepUpLabels(added)} applies at once.` : ""}{removed.length ? ` Taking ${stepUpLabels(removed)} off waits for a second company admin.` : ""}</p>
      <p className="field help" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{removed.length ? "Ask for approval" : "Save"}</button>
      </LayerFoot>
    </div>
  );
}

function Decide({ r, decision, close }: { r: svc.ExportRequestRow; decision: "approve" | "reject"; close: () => void }) {
  const L = useLayer();
  const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (reason.trim().length < REASON_MIN) { setErr(`Give a reason of at least ${REASON_MIN} characters.`); return; }
    setBusy(true);
    try { await svc.decideExportRequest(r.id, decision, reason.trim()); close(); L.toast(decision === "approve" ? (r.kind === "relax" ? "Approved: those exports no longer need a step-up" : "Approved: the role may export now") : "Request rejected"); }
    catch (e) { setErr(apiMessage(e, "Could not record the decision")); setBusy(false); }
  };
  return (
    <div>
      <p style={{ margin: "0 0 6px" }}><strong>{r.title}</strong></p>
      <p className="field help" style={{ marginTop: 0 }}>Requested by {r.requestedBy} on {utcMin(r.createdAt)}.</p>
      <div className="field"><label htmlFor="xd-reason">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="xd-reason" data-focus rows={3} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div>
      <p className="field help" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err}</p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className={`btn ${decision === "approve" ? "btn-primary" : "btn-danger"}`} disabled={busy} onClick={go}>{decision === "approve" ? "Approve" : "Reject"}</button>
      </LayerFoot>
    </div>
  );
}
