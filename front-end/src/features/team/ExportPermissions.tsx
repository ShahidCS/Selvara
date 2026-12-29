import { useEffect, useState } from "react";
import { Chip, DataTable, Icon, RowActions, Skeleton, StatusChip, IconAction } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import { EXPORT_ROLE_LABEL, exportChange, rolesText } from "@/lib/exportPolicy";
import { FLAG_DECISIONS, FLAG_STATUS_TEXT, OWN_FLAG, locationsText, type FlagDecision, type FlagStatus } from "@/lib/exportFlags";
import { stepUpChange, stepUpLabels } from "@/lib/exportDatasets";
import { REASON_MIN } from "@/lib/rules";
import { useApp, useData } from "@/lib/store";
import * as svc from "@/services/exports";
import { WhileClosing } from "@/components/kit/ClosingBanner";

/* WS3 (owner decision D8): who may export each module's tables, in Team & Rules. A company admin always may. Removing a role applies at once
   (and is recorded); adding one waits for a second company admin's approval, never the requester's. Phase 3c-1 (owner decision D1 of phase 3):
   which exports also need a fresh code from an authenticator app or a passkey at export time is the company's choice here too: adding an
   export to the list applies at once, taking one off waits for a second company admin. The server decides every export from the setting.
   Phase 3c-1c (owner decision 1): the flagged exports (refused for secret-looking values) with their decisions, and the blocks. */
export function ExportPermissions({ manage }: { manage: boolean }) {
  const v = useData(); const L = useLayer();
  const [cur, setCur] = useState<svc.ExportSettingsView | null>(null); const [err, setErr] = useState("");
  useEffect(() => { let on = true; svc.getExportSettings().then((x) => { if (on) { setCur(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not load the export permissions")); }); return () => { on = false; }; }, [v]);
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!cur) return <Skeleton />;
  const pending = cur.requests.filter((r) => r.status === "Pending" && r.kind === "widen");
  const relaxWaiting = cur.requests.some((r) => r.status === "Pending" && r.kind === "relax");
  return (
    <div data-testid="export-permissions">
      <div className="sectitle" style={{ marginTop: 0 }}>Export permissions</div>
      <p className="field help" style={{ margin: "0 0 12px" }}>Who may take each module&apos;s data out: the Export on its tables, and every document and report that names its records (the packs on Reports and their schedules, the board pack, the engagement report, and the documents of Controls and Frameworks). A person needs the permission of every module a report draws records from; in the board pack, the other modules stay as totals. Company admins always can. Removing a role applies at once, and holds the report schedules set up by people who may no longer export the data; adding one needs a second company admin&apos;s approval. The exports chosen under Step-up before export also ask for a code from the person&apos;s authenticator app or a passkey. Every export is recorded in the audit log.</p>
      <DataTable<svc.ExportModuleRow> id="export-permissions" label="Export permissions" rows={cur.modules} rowKey={(m) => m.id} sizes={[25]} columns={[
        { key: "name", header: "Module", locked: true, grow: false, width: 240, value: (m) => m.label, render: (m) => <span className="strong">{m.label}</span> },
        { key: "roles", header: "May export", grow: true, value: (m) => rolesText(m.roles), sub: (m) => m.note ?? "", render: (m) => <>{rolesText(m.roles)}{pending.some((r) => r.module === m.id) ? <> <Chip cls="warn" icon="clock">Widening waits for approval</Chip></> : null}</> },
        ...(manage ? [{ key: "act", header: "Actions", render: (m: svc.ExportModuleRow) => <WhileClosing><IconAction icon="edit" label="Change" sm name={`Change who may export ${m.label}`} onClick={() => L.openModal(`Who may export ${m.label}`, (close) => <EditRoles m={m} close={close} />)} /></WhileClosing> }] : []),
      ]} />
      <div className="sectitle" style={{ marginTop: 20 }}>Step-up before export</div>
      <p className="field help" style={{ margin: "0 0 12px" }}>These exports ask for a fresh code from the person&apos;s authenticator app or a passkey, every time. A report or document that holds the same data asks for it too. By default: personal data and the workspace&apos;s own configuration. Adding an export applies at once; taking one off needs a second company admin&apos;s approval.</p>
      <DataTable<svc.StepUpRow> id="export-step-up" label="Step-up before export" rows={cur.stepUp} rowKey={(x) => x.id} sizes={[50, 100]} searchText={(x) => `${x.label} ${x.moduleLabel}`}
        tabs={[{ key: "on", label: "Step-up needed", match: (x: svc.StepUpRow) => x.on }, { key: "off", label: "No step-up", match: (x: svc.StepUpRow) => !x.on }]}
        columns={[
          { key: "label", header: "Export", locked: true, value: (x) => x.label, render: (x) => <span className="strong">{x.label}</span> },
          { key: "module", header: "Module", value: (x) => x.moduleLabel, render: (x) => x.moduleLabel },
          { key: "on", header: "Step-up", value: (x) => (x.on ? "Needed" : "Not needed"), render: (x) => (x.on ? <Chip cls="ok" icon="shieldcheck">Needed</Chip> : <Chip cls="neutral" icon="dot">Not needed</Chip>) },
          { key: "def", header: "Default", value: (x) => (x.byDefault ? "Needed" : "Not needed"), render: (x) => (x.byDefault ? "Needed" : "Not needed") },
        ]} />
      {manage ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
          <WhileClosing><button type="button" className="btn btn-secondary sm" onClick={() => L.openModal("Exports that need a step-up", (close) => <EditStepUp rows={cur.stepUp} close={close} />)}><Icon name="edit" />Change step-up list</button></WhileClosing>
          {relaxWaiting ? <Chip cls="warn" icon="clock">Taking exports off waits for approval</Chip> : null}
        </div>
      ) : null}
      <FlaggedExports cur={cur} manage={manage} />
      <div className="sectitle" style={{ marginTop: 20 }}>Requests for a second company admin</div>
      {cur.requests.length ? (
        <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 8 }}>
          {cur.requests.map((r) => (
            <li key={r.id} className="card" style={{ boxShadow: "none", padding: 10, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ flex: "1 1 260px" }}><strong>{r.title}</strong><span className="field help" style={{ display: "block", margin: 0 }}>Requested by {r.requestedBy} on {utcMin(r.createdAt)}</span></span>
              {r.status === "Pending" ? <Chip cls="warn" icon="clock">Pending</Chip> : <StatusChip s={r.status} />}
              {r.status === "Pending" && manage ? <WhileClosing>{r.mine
                ? <button type="button" className="btn btn-ghost sm" aria-label={`Withdraw: ${r.title}`} onClick={async () => { try { await svc.decideExportRequest(r.id, "withdraw"); L.toast("Request withdrawn"); } catch (e) { L.toast(apiMessage(e, "Could not withdraw the request"), false); } }}><Icon name="x" />Withdraw</button>
                : r.block ? <span className="field help" style={{ margin: 0 }}>{r.block}</span>
                : <span className="btngrp">
                    <button type="button" className="btn btn-secondary sm" aria-label={`Approve: ${r.title}`} onClick={() => L.openModal("Approve request", (close) => <Decide r={r} decision="approve" close={close} />)}><Icon name="check" />Approve</button>
                    <button type="button" className="btn btn-ghost sm" aria-label={`Reject: ${r.title}`} onClick={() => L.openModal("Reject request", (close) => <Decide r={r} decision="reject" close={close} />)}><Icon name="x" />Reject</button>
                  </span>}</WhileClosing> : null}
            </li>
          ))}
        </ul>
      ) : <p className="field help" style={{ margin: 0 }}>No requests yet. A request to let another role export, to take exports off the step-up list or to lift a block on flagged exports appears here for a second company admin.</p>}
    </div>
  );
}

/* Phase 3c-1c (owner decision 1): the exports refused because a value looked like a secret, and the blocks. Only where a value was found is
   shown (column and record), never the value. A company admin other than the person who asked decides; lifting a block needs a second
   company admin (a request in the list below). The server decides every action again (server/ws/exportFlags.ts). */
const FLAG_CHIP: Record<FlagStatus, [string, string]> = {
  Pending: ["warn", "clock"], Allowed: ["info", "check"], Used: ["ok", "check"], Refused: ["bad", "x"], "Blocked-person": ["bad", "x"], "Blocked-company": ["bad", "x"], Expired: ["neutral", "clock"],
};
const FlagChip = ({ s }: { s: FlagStatus }) => <Chip cls={FLAG_CHIP[s][0]} icon={FLAG_CHIP[s][1]}>{FLAG_STATUS_TEXT[s]}</Chip>;
const DECISIONS: FlagDecision[] = ["allow", "refuse", "block-person", "block-company"];
/** While the company is closing one export is allowed or refused, and no block is set or lifted (the server's rule, server/closure.ts closingMay). */
const CLOSING_DECISIONS: FlagDecision[] = ["allow", "refuse"];
const DASH = <span style={{ color: "var(--muted)" }}>—</span>;
const valuesText = (n: number) => `${n} value${n === 1 ? "" : "s"}`;

function FlaggedExports({ cur, manage }: { cur: svc.ExportSettingsView; manage: boolean }) {
  const L = useLayer(); const closing = !!useApp((s) => s.closing); const decisions = closing ? CLOSING_DECISIONS : DECISIONS;
  const b = cur.blocks;
  const lift = (scope: "person" | "company", p?: svc.BlockedPerson) => L.openModal(scope === "company" ? "Lift the company-wide block" : `Lift the block on ${p!.name}`, (close) => <LiftBlock scope={scope} p={p} close={close} />);
  return (
    <>
      <div className="sectitle" style={{ marginTop: 20 }}>Flagged exports</div>
      <p className="field help" style={{ margin: "0 0 12px" }}>An export is refused when a value in it looks like a secret (an access key, a token, a private key, a password written into a record). Only where it was found is kept, never the value. A company admin other than the person who asked decides: allow it once (the same export with the same filters, within 24 hours, values included), refuse it, or block such exports for that person or for the whole company. Lifting a block needs a second company admin.</p>
      <DataTable<svc.FlagRow> id="export-flags" label="Flagged exports" rows={cur.flags} rowKey={(f) => f.id} sizes={[10, 25]} searchText={(f) => `${f.id} ${f.requestedBy} ${f.datasetLabel}`}
        tabs={[{ key: "pending", label: "Waiting for review", match: (f: svc.FlagRow) => f.status === "Pending" }, { key: "history", label: "History", match: (f: svc.FlagRow) => f.status !== "Pending" }]}
        emptyText="No flagged exports. An export refused for a secret-looking value appears here for review."
        columns={[
          { key: "id", header: "Flag", locked: true, nowrap: true, value: (f) => f.id, render: (f) => <span className="strong">{f.id}</span> },
          { key: "who", header: "Requested by", value: (f) => f.requestedBy, render: (f) => f.requestedBy },
          { key: "requestedOn", header: "Requested on", nowrap: true, value: (f) => f.createdAt, render: (f) => <span className="num">{utcMin(f.createdAt)}</span> },
          { key: "export", header: "Export", value: (f) => f.datasetLabel, render: (f) => f.datasetLabel },
          { key: "filters", header: "Filters", defaultHidden: true, value: (f) => f.filters, render: (f) => f.filters || DASH },
          { key: "found", header: "Found", value: (f) => f.count, render: (f) => `${valuesText(f.count)} that look like secrets` },
          { key: "where", header: "Where found", value: (f) => locationsText(f.locations, f.count, 3), render: (f) => locationsText(f.locations, f.count, 3) || DASH },
          { key: "status", header: "Status", value: (f) => FLAG_STATUS_TEXT[f.status], render: (f) => <FlagChip s={f.status} />,
            sub: (f) => (!f.decidedBy && f.status.startsWith("Blocked") ? "Refused at once: no decision needed" : "") },
          { key: "decidedBy", header: "Decided by", value: (f) => f.decidedBy ?? "", emptyWhen: (f) => !f.decidedBy, render: (f) => f.decidedBy || DASH },
          { key: "decidedOn", header: "Decided on", nowrap: true, defaultHidden: true, value: (f) => (f.decidedBy ? f.decidedAt ?? 0 : 0), emptyWhen: (f) => !f.decidedBy, render: (f) => (f.decidedBy ? <span className="num">{utcMin(f.decidedAt ?? 0)}</span> : DASH) },
          { key: "allowedUntil", header: "Allowed until", nowrap: true, defaultHidden: true, value: (f) => (f.status === "Allowed" && f.allowedUntil ? f.allowedUntil : 0), emptyWhen: (f) => !(f.status === "Allowed" && f.allowedUntil), render: (f) => (f.status === "Allowed" && f.allowedUntil ? <span className="num">{utcMin(f.allowedUntil)}</span> : DASH) },
          { key: "note", header: "Note", defaultHidden: true, value: (f) => (f.decidedBy ? f.note ?? "" : ""), emptyWhen: (f) => !(f.decidedBy && f.note), render: (f) => (f.decidedBy && f.note) || DASH },
          ...(manage ? [{ key: "act", header: "Actions", render: (f: svc.FlagRow) => (f.status !== "Pending" ? null : f.mine ? <span className="field help" style={{ margin: 0 }}>{OWN_FLAG}</span>
            : <RowActions of={f.id} actions={decisions.map((k) => ({ label: FLAG_DECISIONS[k].label, name: `${FLAG_DECISIONS[k].label}: ${f.id}`, icon: k === "allow" ? "check" : "x", run: () => L.openModal(`${FLAG_DECISIONS[k].label}: ${f.id}`, (close) => <DecideFlag f={f} decision={k} close={close} />) }))} />) }] : []),
        ]} />
      <div className="sectitle" style={{ marginTop: 16 }}>Blocks on exports with secret-looking values</div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", margin: "0 0 10px" }} data-testid="export-company-block">
        <span>Whole company:</span>
        {b.company ? <Chip cls="bad" icon="x">Blocked</Chip> : <Chip cls="ok" icon="check">Not blocked</Chip>}
        {b.company ? <span className="field help" style={{ margin: 0 }}>by {b.company.by}, {utcMin(b.company.at)}{b.company.note ? `; ${b.company.note}` : ""}</span> : null}
        {b.company && manage && (b.company.liftPending || !closing) ? (b.company.liftPending ? <Chip cls="warn" icon="clock">Lifting waits for approval</Chip>
          : <button type="button" className="btn btn-secondary sm" onClick={() => lift("company")}><Icon name="unlock" />Lift block</button>) : null}
      </div>
      <DataTable<svc.BlockedPerson> id="export-flag-blocks" label="People blocked from exports with secret-looking values" rows={b.people} rowKey={(p) => p.id} sizes={[10, 25]}
        emptyText="Nobody is blocked. A person's flagged exports go to review."
        columns={[
          { key: "name", header: "Person", locked: true, value: (p) => p.name, render: (p) => <span className="strong">{p.name}</span> },
          { key: "state", header: "Status", value: () => "Blocked", render: (p) => (p.liftPending ? <Chip cls="warn" icon="clock">Lifting waits for approval</Chip> : <Chip cls="bad" icon="x">Blocked</Chip>) },
          { key: "by", header: "Blocked by", value: (p) => p.by, render: (p) => p.by },
          { key: "blockedOn", header: "Blocked on", nowrap: true, value: (p) => p.at, render: (p) => <span className="num">{utcMin(p.at)}</span> },
          { key: "note", header: "Note", value: (p) => p.note ?? "", render: (p) => p.note || DASH },
          ...(manage ? [{ key: "act", header: "Actions", render: (p: svc.BlockedPerson) => (p.liftPending || closing ? null : p.self ? <span className="field help" style={{ margin: 0 }}>This block is on your own exports: another company admin asks.</span>
            : <button type="button" className="btn btn-ghost sm" aria-label={`Lift block on ${p.name}`} onClick={() => lift("person", p)}><Icon name="unlock" />Lift block</button>) }] : []),
        ]} />
    </>
  );
}

function DecideFlag({ f, decision, close }: { f: svc.FlagRow; decision: FlagDecision; close: () => void }) {
  const L = useLayer();
  const [note, setNote] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const what = decision === "allow" ? `${f.requestedBy} may run this ${f.datasetLabel} export once, with the same filters, within 24 hours. The file will include the ${valuesText(f.count)} as they are.`
    : decision === "refuse" ? `This export stays refused. ${f.requestedBy} is told; the values stay in the records.`
    : decision === "block-person" ? `This export stays refused, and ${f.requestedBy}'s later exports that hold secret-looking values are refused at once, with no review. Their other exports still work. Lifting the block needs a second company admin.`
    : "This export stays refused, and every export with secret-looking values, by anyone in the company, is refused at once, with no review. Lifting the block needs a second company admin.";
  const go = async () => {
    if (busy) return; setBusy(true);
    try { await svc.decideFlag(f.id, decision, note.trim()); close(); L.toast(decision === "allow" ? `Allowed once: ${f.requestedBy} is told` : decision === "refuse" ? `Refused: ${f.requestedBy} is told` : decision === "block-person" ? `Blocked: ${f.requestedBy}'s flagged exports are refused at once` : "Blocked for the whole company"); }
    catch (e) { setErr(apiMessage(e, "Could not record the decision")); setBusy(false); }
  };
  return (
    <div>
      <p style={{ margin: "0 0 6px" }}><strong>{f.datasetLabel} export by {f.requestedBy}</strong> <FlagChip s={f.status} /></p>
      <p className="field help" style={{ marginTop: 0 }}>{valuesText(f.count)} that look like secrets, in {locationsText(f.locations, f.count, 10)}. Filters: {f.filters}. The values are never shown here.</p>
      <p style={{ margin: "0 0 10px", lineHeight: "var(--type-body-md-lh)" }}>{what}</p>
      <div className="field"><label htmlFor="xf-note">Note (optional)</label><textarea className="input" id="xf-note" data-focus rows={2} maxLength={300} value={note} onChange={(e) => { setNote(e.target.value); setErr(""); }} /></div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className={`btn ${decision === "allow" ? "btn-primary" : "btn-danger"}`} disabled={busy} onClick={go}>{FLAG_DECISIONS[decision].label}</button>
      </LayerFoot>
    </div>
  );
}

function LiftBlock({ scope, p, close }: { scope: "person" | "company"; p?: svc.BlockedPerson; close: () => void }) {
  const L = useLayer();
  const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    if (reason.trim().length < REASON_MIN) { setErr(`Give a reason of at least ${REASON_MIN} characters (a second company admin reads it).`); return; }
    setBusy(true);
    try { await svc.liftFlagBlock(scope, p?.id ?? null, reason.trim()); close(); L.toast("Sent for approval: a second company admin decides"); }
    catch (e) { setErr(apiMessage(e, "Could not ask to lift the block")); setBusy(false); }
  };
  return (
    <div>
      <p style={{ margin: "0 0 10px", lineHeight: "var(--type-body-md-lh)" }}>{scope === "company" ? "When a second company admin approves, flagged exports go to review again instead of being refused at once." : `When a second company admin approves, ${p!.name}'s flagged exports go to review again instead of being refused at once.`} The block stays until then.</p>
      <div className="field"><label htmlFor="xf-lift">Why lift it? (at least {REASON_MIN} characters)</label><textarea className="input" id="xf-lift" data-focus rows={2} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={go}>Ask for approval</button>
      </LayerFoot>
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
      L.toast(`${out.pending ? `Sent for approval: a second company admin decides${removed.length ? "; the removal applies now" : ""}` : `${m.label}: ${rolesText(out.roles)} may export`}${out.held.length ? `. Report schedules now held: ${out.held.join(", ")}` : ""}`);
    } catch (e) { setErr(apiMessage(e, "Could not change who may export")); setBusy(false); }
  };
  return (
    <div>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="field help" style={{ marginBottom: 8 }}>Roles that may export {m.label}. Default: {rolesText(m.defaults)}.{m.note ? ` ${m.note}` : ""}</legend>
        {m.choices.map((r) => (
          <label key={r} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
            <input type="checkbox" checked={r === "admin" || roles.includes(r)} disabled={r === "admin"} onChange={(e) => { setErr(""); setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r)); }} />
            {EXPORT_ROLE_LABEL[r] ?? r}{r === "admin" ? <span className="field help" style={{ margin: 0 }}>(always)</span> : null}
          </label>
        ))}
      </fieldset>
      {added.length ? <div className="field"><label htmlFor="xp-reason">Why add {rolesText(added)}? (at least {REASON_MIN} characters)</label><textarea className="input" id="xp-reason" rows={2} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div> : null}
      <p className="field help" style={{ margin: "4px 0 0" }}>{added.length ? `Adding ${rolesText(added)} waits for a second company admin.` : ""}{removed.length ? ` Removing ${rolesText(removed)} applies at once.` : ""}</p>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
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
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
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
    try { await svc.decideExportRequest(r.id, decision, reason.trim()); close(); L.toast(decision === "approve" ? (r.kind === "unblock" ? "Approved: the block is lifted" : r.kind === "relax" ? "Approved: those exports no longer need a step-up" : "Approved: the role may export now") : "Request rejected"); }
    catch (e) { setErr(apiMessage(e, "Could not record the decision")); setBusy(false); }
  };
  return (
    <div>
      <p style={{ margin: "0 0 6px" }}><strong>{r.title}</strong></p>
      <p className="field help" style={{ marginTop: 0 }}>Requested by {r.requestedBy} on {utcMin(r.createdAt)}.</p>
      <div className="field"><label htmlFor="xd-reason">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="xd-reason" data-focus rows={3} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className={`btn ${decision === "approve" ? "btn-primary" : "btn-danger"}`} disabled={busy} onClick={go}>{decision === "approve" ? "Approve" : "Reject"}</button>
      </LayerFoot>
    </div>
  );
}
