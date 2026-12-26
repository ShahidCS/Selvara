import { Fragment, useEffect, useState } from "react";
import { Chip, DataTable, Icon, Select, SelectList, type DTColumn } from "@/components/ui";
import { LayerFoot, useLayer } from "@/components/shell/LayerProvider";
import { MemberSelect, useMembers } from "@/components/kit/MemberSelect";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import type { Approval } from "@/lib/approvals";
import { reasonBlock } from "@/lib/rules";
import {
  ROPA_APPROVAL_TTL_H, ROPA_FIELDS, ROPA_NOTE_MAX, ROPA_PROCESSOR_FIELDS, ROPA_RETIRE_KIND, ROPA_REVIEW_MONTHS, ROPA_ROLE_NEEDED, ROPA_ROLE_NOT_SET, ROPA_ROLES, ROPA_WAITING, ropaChanges, ropaFieldsBlock,
  ropaFieldsFor, ropaFieldsOf, ropaNoteBlock, ropaRoleLabel, ropaRows, type RopaFieldDef, type RopaFields, type RopaRole,
} from "@/lib/ropaRegister";
import { useData } from "@/lib/store";
import * as svc from "./services/ropa";

/* GAP-072 (owner decision 13): the company's own Record of Processing Activities (GDPR Article 30) in production. Company admins keep it: an
   activity starts as a draft (blank or from the reference template), and a draft is in force only once a different company admin approves it
   under RoPA approvals, never the person who submitted it or anyone who edited that draft. Every approved version is kept; retiring is
   approved the same way. The server checks every rule again (server/ws/ropa.ts); these buttons only explain them. */

type A = svc.RopaActivityView;
/** The version in force's role (a draft's while there is none): what the filter and the export compare. */
const roleOf = (a: A) => ropaRoleLabel(a.current ?? a.draft?.fields);
const nameOf = (a: A) => a.draft?.fields.name ?? a.current?.name ?? a.id;
const BLANK = Object.fromEntries(ROPA_FIELDS.map((f) => [f.key, ""])) as RopaFields;

function status(a: A) {
  if (a.status === "Retired") return <Chip cls="neutral" icon="x">Retired</Chip>;
  if (a.awaiting) return <Chip cls="warn" icon="clock">{a.awaiting.kind === ROPA_RETIRE_KIND ? "Retirement awaiting approval" : "Awaiting approval"}</Chip>;
  if (a.status === "Approved") return a.draft ? <Chip cls="info" icon="edit">In force, draft changes</Chip> : <Chip cls="ok" icon="check">In force</Chip>;
  return <Chip cls="neutral" icon="edit">Draft, not in force</Chip>;
}
const statusText = (a: A) => a.status === "Retired" ? "Retired" : a.awaiting ? "Awaiting approval" : a.status === "Approved" ? (a.draft ? "In force, draft changes" : "In force") : "Draft";

export function ApiRopaRegister() {
  const L = useLayer(); const v = useData();
  const [data, setData] = useState<svc.RopaRegisterView | null>(null); const [loadErr, setLoadErr] = useState("");
  const load = () => svc.getRopa().then((x) => { setData(x); setLoadErr(""); }, (e) => setLoadErr(apiMessage(e, "Could not load the RoPA register")));
  useEffect(() => { void load(); }, [v]);
  if (loadErr) return <p role="alert" style={{ color: "var(--bad-ink)" }}><Icon name="alert" /> {loadErr}</p>;
  if (!data) return <p className="field help" role="status">Loading the RoPA register…</p>;
  const live = data.activities.filter((a) => a.status !== "Retired");
  const full = live.length >= data.max ? `The register holds at most ${data.max} activities. Retire one first.` : null;
  const adopted = new Set(live.map((a) => a.template).filter(Boolean));
  const free = data.template.filter((p) => !adopted.has(p.id));
  const waitOr = (a: A, other: string | null) => (a.status === "Retired" ? "A retired activity can't be changed." : a.awaiting ? ROPA_WAITING : other);

  const cols: DTColumn<A>[] = [
    { key: "id", header: "ID", value: (a) => a.id, locked: true, render: (a) => <span className="tag num">{a.id}</span> },
    { key: "name", header: "Activity", value: (a) => nameOf(a), render: (a) => <span className="strong" style={{ display: "block", minWidth: 160, maxWidth: 320 }}>{nameOf(a)}</span> },
    { key: "role", header: "Role", value: roleOf, render: (a) => (roleOf(a) === ROPA_ROLE_NOT_SET ? <Chip cls="warn" icon="alert">{ROPA_ROLE_NOT_SET}</Chip> : roleOf(a)) },
    { key: "owner", header: "Owner", value: (a) => a.owner ?? a.draft?.owner ?? "", render: (a) => a.owner ?? a.draft?.owner ?? "—" },
    { key: "status", header: "Status", value: statusText, render: status },
    { key: "ver", header: "Version", value: (a) => a.ver, render: (a) => <span className="num">{a.ver ? `v${a.ver}` : "—"}</span> },
    { key: "review", header: "Next review", value: (a) => a.reviewDue ?? "",
      render: (a) => a.status !== "Approved" || !a.reviewDue ? <span style={{ color: "var(--faint)" }}>—</span>
        : a.overdue ? <Chip cls="bad" icon="alert">Overdue since {a.reviewDue}</Chip> : <span className="num">{a.reviewDue}</span> },
    { key: "by", header: "Approved by", value: (a) => a.approvedBy ?? "", render: (a) => a.approvedBy ?? "—" },
    { key: "ref", header: "Reference", value: (a) => a.template ?? "", render: (a) => (a.template ? <span className="tag num">{a.template}</span> : <span style={{ color: "var(--faint)" }}>—</span>) },
  ];
  const open = (a: A) => L.openDrawer(`${a.id} ${nameOf(a)}`, a.status === "Retired" ? "Retired" : a.ver ? `Version ${a.ver} in force` : "Draft, never approved", () => <Details a={a} />);
  return (
    <div>
      <p className="field help" style={{ margin: "0 0 12px", maxWidth: "none" }}>
        Your company&apos;s Record of Processing Activities under GDPR Article 30. Company admins keep it: add an activity (blank or from the reference template), say whether your company is its controller, a joint controller or a processor, edit its draft and submit it. A different company admin approves each version under RoPA approvals before it is in force, never someone who edited that draft. Every approved version is kept, each is due for review {ROPA_REVIEW_MONTHS} months after its approval, and every change is in this log (category RoPA). The export lists the versions in force, of the role you filter by. Your DPO owns the content.
      </p>
      <div className="btngrp" style={{ marginBottom: 10 }}>
        <button className="btn btn-secondary" disabled={!!full} title={full ?? undefined} onClick={() => L.openDrawer("Add activity", "A draft until a second company admin approves it", (close) => <EditForm close={close} />)}><Icon name="plus" />Add activity</button>
        <button className="btn btn-secondary" disabled={!!full || !free.length} title={full ?? (free.length ? undefined : "Every reference activity is in your register.")} onClick={() => L.openModal("Add from the reference template", (close) => <AdoptForm free={free} close={close} />)}><Icon name="plus" />Add from the reference template</button>
      </div>
      {full ? <p className="field help" role="note" style={{ marginTop: 0 }}>{full}</p> : null}
      <DataTable<A> id="ropa-register" label="RoPA register" rows={data.activities} rowKey={(a) => a.id} rowLabel={(a) => `${a.id} ${nameOf(a)}`} columns={cols}
        searchText={(a) => `${a.id} ${nameOf(a)} ${a.owner ?? a.draft?.owner ?? ""} ${a.template ?? ""}`}
        emptyText="No activities yet. Add one, blank or from the reference template; it takes effect once a second company admin approves it."
        tabs={[{ key: "live", label: "In force", match: (a: A) => a.status === "Approved" }, { key: "draft", label: "Drafts", match: (a: A) => !!a.draft }, { key: "retired", label: "Retired", match: (a: A) => a.status === "Retired" }]}
        filters={[{ key: "role", label: "Role", options: [...ROPA_ROLES.map((r) => r.label), ROPA_ROLE_NOT_SET], get: roleOf }]}
        rowActions={(a) => [
          { label: `View ${a.id}`, run: () => open(a) },
          { label: `Edit ${a.id}`, run: () => L.openDrawer(`Edit ${a.id}`, a.ver ? `Changes stay a draft; version ${a.ver} stays in force until a second admin approves them` : "A draft until a second company admin approves it", (close) => <EditForm a={a} close={close} />), whyNot: waitOr(a, null) },
          { label: `Submit ${a.id} for approval`, run: () => L.openModal(`Submit ${a.id} for approval`, (close) => <SubmitForm a={a} close={close} />, undefined, { wide: true }), whyNot: waitOr(a, a.draft ? null : "There is no draft to submit. Edit the activity first.") },
          { label: `Discard the draft of ${a.id}`, run: () => L.openModal(`Discard the draft of ${a.id}`, (close) => <DiscardForm a={a} close={close} />), whyNot: waitOr(a, a.draft ? null : "There is no draft to discard.") },
          { label: `Retire ${a.id}`, run: () => L.openModal(`Retire ${a.id}`, (close) => <RetireForm a={a} close={close} />), whyNot: waitOr(a, a.status === "Approved" ? null : "Only an activity in force is retired. Discard a draft that was never approved instead.") },
          { label: `Version history of ${a.id}`, run: () => L.openModal(`Version history of ${a.id}`, () => <History a={a} />, undefined, { wide: true }), whyNot: a.ver ? null : "No version has been approved yet." },
        ]} />
    </div>
  );
}

const Fields = ({ f, changed }: { f: RopaFields; changed?: string[] }) => (
  <dl className="meta-grid lstart" style={{ gridTemplateColumns: "max-content minmax(0,1fr)", marginTop: 0 }}>
    {ropaRows(f).map((d) => <Fragment key={d.label}><dt>{d.label}{changed?.includes(d.label) ? <> <span className="tag">changed</span></> : null}</dt><dd style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{d.value}</dd></Fragment>)}
  </dl>
);

const HELP: Record<string, string> = { controllers: "Name each controller you process for, with its contact.", processing: "What you do with the data for them, for example hosting, payroll runs or support." };
/** The role, chosen first: it decides which fields the record has. */
function RoleField({ id, value, onChange }: { id: string; value: RopaRole | undefined; onChange: (r: RopaRole | undefined) => void }) {
  return (
    <div className="field"><label htmlFor={id}>Role <span style={{ color: "var(--bad-ink)" }}>*</span></label>
      <Select id={id} value={value ?? ""} onChange={(e) => onChange(ROPA_ROLES.find((r) => r.key === e.target.value)?.key)} aria-describedby={`${id}-help`}>
        <option value="">Choose your company&apos;s role</option>{ROPA_ROLES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
      </Select>
      <p className="field help" id={`${id}-help`}>{ROPA_ROLES.find((r) => r.key === value)?.help ?? "What your company is for this activity under the GDPR. It decides what the record asks for."}</p></div>
  );
}
function TextField({ d, value, onChange }: { d: RopaFieldDef; value: string; onChange: (v: string) => void }) {
  const help = d.min === 1 ? "Write \"None\" if there are none." : HELP[d.key]; const id = `ropa-${d.key}`;
  return (
    <div className="field">
      <label htmlFor={id}>{d.label}</label>
      {d.key === "name"
        ? <input className="input" id={id} maxLength={d.max} value={value} onChange={(e) => onChange(e.target.value)} />
        : <textarea maxLength={d.max} className="input" id={id} rows={d.max > 400 ? 3 : 2} style={{ resize: "vertical" }} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={help ? `${id}-help` : undefined} />}
      {help ? <p className="field help" id={`${id}-help`}>{help}</p> : null}
    </div>
  );
}

function Details({ a }: { a: A }) {
  const changed = a.draft ? ropaChanges(a.current, a.draft.fields, a.ownerId, a.draft.ownerId) : [];
  return (
    <div>
      {a.current ? (
        <section aria-labelledby="rd-cur">
          <div className="sectitle" id="rd-cur">{a.status === "Retired" ? `Version ${a.ver} (retired${a.retiredBy ? ` by approval of ${a.retiredBy}` : ""})` : `Version ${a.ver} in force`}</div>
          <p className="field help" style={{ margin: "0 0 8px" }}>Owner {a.owner}. Approved by {a.approvedBy}{a.approvedAt ? ` on ${utcMin(a.approvedAt)}` : ""}.{a.reviewDue && a.status === "Approved" ? ` Next review ${a.reviewDue}${a.overdue ? " (overdue)" : ""}.` : ""}</p>
          <Fields f={a.current} />
        </section>
      ) : null}
      {a.draft ? (
        <section aria-labelledby="rd-draft" style={{ marginTop: a.current ? 16 : 0 }}>
          <div className="sectitle" id="rd-draft">{a.current ? "Draft changes, not in force" : "Draft, not in force"}</div>
          <p className="field help" style={{ margin: "0 0 8px" }}>Owner {a.draft.owner}. Edited by {a.draft.editors.join(", ")}; last saved {utcMin(a.draft.savedAt)}.{a.current ? ` Changed: ${changed.length ? changed.join(", ") : "nothing yet"}.` : ""}{a.awaiting ? ` Waiting for approval, requested by ${a.awaiting.requestedBy}.` : ""}</p>
          <Fields f={a.draft.fields} changed={a.current ? changed : undefined} />
        </section>
      ) : null}
    </div>
  );
}

function EditForm({ a, close }: { a?: A; close: () => void }) {
  const L = useLayer(); const members = useMembers();
  const me = members.find((m) => m.self)?.id ?? "";
  const [f, setF] = useState<RopaFields>(a?.draft?.fields ?? a?.current ?? BLANK);
  const [owner, setOwner] = useState(a?.draft?.ownerId ?? a?.ownerId ?? me);
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; const clean = ropaFieldsOf(f); const why = ropaFieldsBlock(clean); if (why) { setErr(why); return; }
    if (!owner) { setErr("Choose the activity's owner from the company's active members."); return; }
    setBusy(true);
    try {
      if (a) { await svc.saveRopaDraft(a.id, clean, owner); L.toast(`${a.id}: draft saved. Submit it for approval to put it in force.`); }
      else { const r = await svc.createRopa({ fields: clean, ownerId: owner }); L.toast(`${r.id} added as a draft. Submit it for approval to put it in force.`); }
      close();
    } catch (x) { setErr(apiMessage(x, "Could not save the draft")); setBusy(false); }
  };
  return (
    <>
      <RoleField id="ropa-role" value={f.role} onChange={(role) => { setF({ ...f, role }); setErr(""); }} />
      {ropaFieldsFor(f.role).map((d) => <TextField key={d.key} d={d} value={f[d.key] ?? ""} onChange={(v) => { setF({ ...f, [d.key]: v }); setErr(""); }} />)}
      <MemberSelect id="ropa-owner" value={owner} onChange={(x) => { setOwner(x); setErr(""); }} help="The person accountable for this activity. They are told when a version naming them comes into force." />
      <p className="field help" role="alert" style={{ color: "var(--bad-ink)", display: err ? "block" : "none" }}>{err ? <><Icon name="alert" /> {err}</> : null}</p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={go}>Save draft</button></LayerFoot>
    </>
  );
}

function AdoptForm({ free, close }: { free: svc.RopaRegisterView["template"]; close: () => void }) {
  const L = useLayer(); const [id, setId] = useState(free[0]?.id ?? ""); const [own, setOwn] = useState<Pick<RopaFields, "role" | "controllers" | "processing">>({}); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const p = free.find((x) => x.id === id);
  const go = async () => {
    if (busy || !p) return; if (!own.role) { setErr(ROPA_ROLE_NEEDED); return; } const why = ropaFieldsBlock(ropaFieldsOf({ ...p, ...own })); if (why) { setErr(why); return; } setBusy(true);
    try { const r = await svc.createRopa({ template: p.id, fields: own }); L.toast(`${r.id} added as a draft from ${p.id}. Adapt it to your company, then submit it for approval.`); close(); }
    catch (x) { setErr(apiMessage(x, "Could not add the activity")); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>The reference template is the product&apos;s own list of what it processes for a company. A copy becomes a draft in your register, owned by you, to adapt before a second company admin approves it.</p>
      <div className="field"><label htmlFor="ropa-adopt">Reference activity</label>
        <SelectList className="select" id="ropa-adopt" value={id} onChange={(e) => { setId(e.target.value); setErr(""); }}>{free.map((x) => <option key={x.id} value={x.id}>{x.id} {x.name}</option>)}</SelectList></div>
      <RoleField id="ropa-adopt-role" value={own.role} onChange={(role) => { setOwn({ ...own, role }); setErr(""); }} />
      {own.role === "processor" ? ROPA_PROCESSOR_FIELDS.map((d) => <TextField key={d.key} d={d} value={own[d.key] ?? ""} onChange={(v) => { setOwn({ ...own, [d.key]: v }); setErr(""); }} />) : null}
      {p ? <Fields f={ropaFieldsOf({ ...p, ...own })} /> : null}
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy || !p} onClick={go}>Add as a draft</button></LayerFoot>
    </>
  );
}

function SubmitForm({ a, close }: { a: A; close: () => void }) {
  const L = useLayer(); const [note, setNote] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const changed = a.draft ? ropaChanges(a.current, a.draft.fields, a.ownerId, a.draft.ownerId) : [];
  const go = async () => {
    if (busy) return; const bad = ropaNoteBlock(note); if (bad) { setErr(bad); return; }
    setBusy(true);
    try { await svc.submitRopa(a.id, note.trim()); L.toast(`Sent for approval: a different company admin approves version ${a.ver + 1} of ${a.id} under RoPA approvals`); close(); }
    catch (x) { setErr(apiMessage(x, "Could not submit the draft")); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>
        Version {a.ver + 1} {a.ver ? `replaces version ${a.ver} once approved` : "is the first version"}. {a.ver ? `Changed: ${changed.length ? changed.join(", ") : "nothing (a review with no change)"}. ` : ""}
        A different company admin approves it within {ROPA_APPROVAL_TTL_H} hours; you{a.draft && a.draft.editors.length > 1 ? ` and the draft's other editors (${a.draft.editors.slice(1).join(", ")})` : ""} can&apos;t. Until then the activity can&apos;t be changed.
      </p>
      {a.draft ? <Fields f={a.draft.fields} changed={a.current ? changed : undefined} /> : null}
      <div className="field"><label htmlFor="ropa-note">What changed and why <span style={{ color: "var(--bad-ink)" }}>*</span></label>
        <textarea className="input" id="ropa-note" data-focus rows={3} maxLength={ROPA_NOTE_MAX} style={{ resize: "vertical" }} value={note} onChange={(e) => { setNote(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "ropa-note-err" : undefined} /></div>
      <p className="field help errmsg" id="ropa-note-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-primary" disabled={busy} onClick={go}>Submit for approval</button></LayerFoot>
    </>
  );
}

function DiscardForm({ a, close }: { a: A; close: () => void }) {
  const L = useLayer(); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; setBusy(true);
    try { const r = await svc.discardRopaDraft(a.id); L.toast(r.removed ? `${a.id} removed: it was never approved` : `Draft discarded: version ${a.ver} of ${a.id} stays in force`); close(); }
    catch (x) { setErr(apiMessage(x, "Could not discard the draft")); setBusy(false); }
  };
  return (
    <>
      <p style={{ marginTop: 0 }}>{a.ver ? `The draft changes are discarded. Version ${a.ver} stays in force.` : `${a.id} was never approved, so it is removed from the register. The log keeps the record of it.`}</p>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-danger" disabled={busy} onClick={go}>Discard</button></LayerFoot>
    </>
  );
}

function RetireForm({ a, close }: { a: A; close: () => void }) {
  const L = useLayer(); const [reason, setReason] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return; const bad = reasonBlock(reason); if (bad) { setErr(bad); return; }
    setBusy(true);
    try { await svc.retireRopa(a.id, reason.trim()); L.toast(`Sent for approval: a different company admin approves retiring ${a.id} under RoPA approvals`); close(); }
    catch (x) { setErr(apiMessage(x, "Could not request retiring the activity")); setBusy(false); }
  };
  return (
    <>
      <p className="field help" style={{ marginTop: 0 }}>Retire an activity the company no longer carries out. A different company admin approves it within {ROPA_APPROVAL_TTL_H} hours; version {a.ver} stays in force until then. A retired activity leaves the export, and its versions are kept.</p>
      <div className="field"><label htmlFor="ropa-retire">Reason <span style={{ color: "var(--bad-ink)" }}>*</span></label>
        <textarea className="input" id="ropa-retire" data-focus rows={3} maxLength={300} style={{ resize: "vertical" }} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} aria-invalid={!!err} aria-describedby={err ? "ropa-retire-err" : undefined} /></div>
      <p className="field help errmsg" id="ropa-retire-err" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-danger" disabled={busy} onClick={go}>Request retirement</button></LayerFoot>
    </>
  );
}

function History({ a }: { a: A }) {
  const [vs, setVs] = useState<svc.RopaVersionView[] | null>(null); const [err, setErr] = useState("");
  useEffect(() => { svc.ropaVersions(a.id).then(setVs, (e) => setErr(apiMessage(e, "Could not load the versions"))); }, [a.id]);
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!vs) return <p className="field help" role="status">Loading the versions…</p>;
  return (
    <div>
      {vs.map((x, i) => (
        <section key={x.id} aria-labelledby={`rv-${x.v}`} style={{ borderTop: i ? "1px solid var(--line)" : undefined, paddingTop: i ? 12 : 0, marginTop: i ? 12 : 0 }}>
          <div className="sectitle" id={`rv-${x.v}`}>Version {x.v}{i === 0 && a.status === "Approved" ? " (in force)" : ""}</div>
          <p className="field help" style={{ margin: "0 0 8px" }}>Approved by {x.approvedBy} on {utcMin(x.approvedAt)}; requested by {x.requestedBy}; edited by {x.editors.join(", ")}. Owner {x.owner}. Note: {x.note}</p>
          <Fields f={x.fields} changed={vs[i + 1] ? ropaChanges(vs[i + 1].fields, x.fields) : undefined} />
        </section>
      ))}
    </div>
  );
}

/** What a RoPA request changes, read in the Approve and Reject dialogs before the reason (ApprovalsPanel `review`). */
export function RopaReview({ a }: { a: Approval }) {
  const p = a.payload as { fields?: RopaFields; prev?: RopaFields | null; owner?: string; prevOwner?: string | null; note?: string; editors?: string[]; reason?: string; name?: string; v?: number };
  if (a.kind === ROPA_RETIRE_KIND) return <dl className="meta-grid lstart" style={{ gridTemplateColumns: "max-content minmax(0,1fr)" }}><dt>Activity</dt><dd>{String(a.subject ?? "")} {p.name}</dd><dt>Version in force</dt><dd className="num">v{p.v}</dd><dt>Reason</dt><dd>{p.reason}</dd></dl>;
  if (!p.fields) return null;
  const changed = ropaChanges(p.prev ?? null, p.fields, p.prevOwner ?? null, p.owner ?? null);
  return (
    <div>
      <p className="field help" style={{ margin: "8px 0" }}>Version {p.v}{p.prev ? "" : " (the first)"}. {p.prev ? `Changed: ${changed.filter((x) => x !== "Owner").join(", ") || "no field"}${p.prevOwner !== p.owner ? `; owner ${p.prevOwner} → ${p.owner}` : ""}.` : `Owner ${p.owner}.`} Edited by {(p.editors ?? []).join(", ")}. Note: {p.note}</p>
      <dl className="meta-grid lstart" style={{ gridTemplateColumns: "max-content minmax(0,1fr)" }}>
        {ropaRows(p.fields, p.prev).map((d) => (
          <Fragment key={d.label}><dt>{d.label}{d.was !== undefined ? <> <span className="tag">changed</span></> : null}</dt><dd style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{d.was !== undefined ? <><span style={{ color: "var(--muted)" }}>Was: {d.was}</span><br /></> : null}{d.value}</dd></Fragment>
        ))}
      </dl>
    </div>
  );
}
