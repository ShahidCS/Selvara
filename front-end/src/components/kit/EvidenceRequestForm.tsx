/* WS4: asking a colleague for evidence, the same form wherever it starts (a control's page, a framework requirement's mapped control, the
   Evidence page, the Controls bulk action). Assignee (any eligible active member, found by typing), due date, instructions (required) and the
   file types expected (optional, from the evidence allowlist). The rules are checked here only to explain; the server decides (production)
   or the demonstration's service applies the same rules. A bulk request makes one request per selected control and shows each outcome.
   Phase 4c follow-up: for an audit engagement (decision B) the form asks for a title instead of a control; an external auditor whose request
   repeats an open one joins it (decision A), and the form says so. */
import { useMemo, useState } from "react";
import { Chip, Icon, Select } from "@/components/ui";
import { LayerFoot, type LayerApi } from "@/hooks/useLayer";
import { useMembers } from "@/components/kit/MemberSelect";
import { apiMessage } from "@/components/kit/serverRequests";
import { DATA } from "@/lib/data";
import { TYPE_GROUPS, SURFACE_TYPES } from "@/lib/uploadPolicy";
import { ER_INSTRUCTIONS, ER_TITLE, erInstructionsBlock, erTitleBlock, type ErStatus } from "@/lib/evidenceRequests";
import { dayAhead, dueProblem, eligibleAssignees, requestEvidence, requestEvidenceDemo, type ErPerson } from "@/services/evidenceRequests";
import { runBulk, type BulkOutcome } from "@/services/bulk";
import { scoped } from "@/services/audits";
import { useGo } from "@/lib/route";

/** A request's status in words and an icon (never colour alone). "Rejected" reads "Returned": it went back to the assignee. */
const ER_CHIP: Record<ErStatus, [string, string, string]> = {
  Open: ["warn", "dot", "Open"], Submitted: ["info", "clock", "Submitted"], Accepted: ["ok", "check", "Accepted"],
  Rejected: ["bad", "back", "Returned"], Cancelled: ["neutral", "x", "Cancelled"], Overdue: ["bad", "alert", "Overdue"],
};
export function ErStatusChip({ s }: { s: ErStatus }) { const [cls, icon, label] = ER_CHIP[s] ?? ["neutral", "dot", s]; return <Chip cls={cls} icon={icon}>{label}</Chip>; }

/** A message from the request rules, with the page of a request it names as a link (decision 5: a refusal names the open request). */
export function ErMessage({ text }: { text: string }) {
  const go = useGo();
  // "ER-3 (/ws/work/ER-3)" becomes a link "ER-3" to that page
  const parts = text.split(/(ER-\d{1,7} \(\/ws\/(?:work|evidence)\/ER-\d{1,7}\))/);
  return <>{parts.map((s, i) => {
    if (!(i % 2)) return s;
    const [id, path] = [s.slice(0, s.indexOf(" ")), s.slice(s.indexOf("(") + 1, -1)];
    return <a key={i} href={path} onClick={(e) => { e.preventDefault(); go(path); }}>{id}</a>;
  })}</>;
}

export interface ErTarget { controlId?: string | null; fw?: string | null; ref?: string | null; /** decision B: an audit engagement (the request then has a title) */ engagementId?: string | null;
  /** what the request is for, in words */ label?: string }
export function openRequestEvidence(L: LayerApi, target: ErTarget, done?: (id: string) => void) {
  L.openModal("Request evidence", (close) => <RequestForm target={target} close={close} toast={L.toast} done={done} />);
}
export function openRequestEvidenceBulk(L: LayerApi, ids: string[]) {
  L.openModal(`Request evidence: ${ids.length} control${ids.length === 1 ? "" : "s"}`, (close) => <RequestForm bulk={ids} close={close} toast={L.toast} />);
}

/** The assignee picker: type to narrow the list, then choose. */
export function AssigneePicker({ value, onChange, idBase = "er", label = "Who should provide it", help }: { value: string; onChange: (p: ErPerson | null) => void; idBase?: string; label?: string; help?: string }) {
  const members = useMembers(); const [q, setQ] = useState("");
  const people = useMemo(() => eligibleAssignees(members), [members]);
  const shown = people.filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="field">
      <label htmlFor={`${idBase}-who`}>{label} <span style={{ color: "var(--bad-ink)" }}>*</span></label>
      <input className="input" type="search" id={`${idBase}-find`} aria-label="Find a person" placeholder="Type a name to find a person" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 6 }} />
      <Select id={`${idBase}-who`} value={value} onChange={(e) => onChange(people.find((p) => p.id === e.target.value) ?? null)} aria-describedby={`${idBase}-who-help`}>
        <option value="">{shown.length ? "Choose a person" : "No one matches"}</option>
        {shown.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>
      <p className="field help" id={`${idBase}-who-help`}>{help ?? "Any active member with My Work, except you. External auditors, vendors and Trust Center visitors cannot be asked."}</p>
    </div>
  );
}

function RequestForm({ target, bulk, close, toast, done }: { target?: ErTarget; bulk?: string[]; close: () => void; toast: LayerApi["toast"]; done?: (id: string) => void }) {
  const [who, setWho] = useState<ErPerson | null>(null);
  const [due, setDue] = useState(dayAhead(14)); const [ins, setIns] = useState(""); const [types, setTypes] = useState<string[]>([]);
  const [ctl, setCtl] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const [out, setOut] = useState<BulkOutcome | null>(null);
  const [title, setTitle] = useState(""); const forEngagement = !bulk && !!target?.engagementId;
  const pickControl = !bulk && !forEngagement && !target?.controlId && !(target?.fw && target?.ref);
  const controls = pickControl ? scoped("controls", DATA.controls) as { id: string; title: string }[] : [];
  const flip = (x: string) => setTypes((t) => (t.includes(x) ? t.filter((y) => y !== x) : [...t, x]));
  const go = async () => {
    if (busy) return;
    const problem = (forEngagement ? erTitleBlock(title) : null) || (!who ? "Choose who should provide the evidence." : null) || (pickControl && !ctl ? "Choose the control the evidence is for." : null) || dueProblem(due) || erInstructionsBlock(ins);
    if (problem) { setErr(problem); return; }
    setBusy(true); setErr("");
    try {
      if (bulk) {
        const o = await runBulk("controls.request-evidence", "Controls: request evidence", bulk, { assigneeId: who!.id, due, instructions: ins, types }, (id) => requestEvidenceDemo(id, { assignee: who, due, instructions: ins, types }));
        setOut(o); toast(o.failed ? `${o.done} of ${bulk.length} requested; ${o.failed} skipped` : `Evidence requested for ${o.done} control${o.done === 1 ? "" : "s"}`, o.failed ? "info" : "ok");
      } else {
        const r = await requestEvidence(forEngagement ? { engagementId: target!.engagementId, title, assignee: who, due, instructions: ins, types }
          : { controlId: target?.controlId ?? (ctl || null), fw: target?.fw ?? null, ref: target?.ref ?? null, assignee: who, due, instructions: ins, types });
        // decision A: an external auditor's duplicate joins the open request (the earlier due date wins while it waits for its assignee)
        close(); toast(r.joined ? `${who!.name} already had an open request for this evidence: you joined ${r.id}` : `Evidence requested from ${who!.name} (${r.id})`, "ok"); done?.(r.id);
      }
    } catch (e) { setErr(apiMessage(e, "The request could not be sent. Try again.")); }
    setBusy(false);
  };
  if (out) return (
    <div data-testid="bulk-outcome">
      <p style={{ marginTop: 0 }} role="status">{out.done} of {bulk!.length} controls requested{out.failed ? `; ${out.failed} skipped` : ""}.</p>
      <ul style={{ margin: 0, paddingLeft: 0, listStyle: "none", display: "grid", gap: 6 }}>
        {out.results.map((r) => <li key={r.id} style={{ display: "flex", gap: 6, alignItems: "baseline" }}><Icon name={r.ok ? "check" : "alert"} /><span><strong className="num">{r.id}</strong>: {r.ok ? r.outcome ?? "requested" : <span style={{ color: "var(--bad-ink)" }}>skipped. <ErMessage text={r.error ?? ""} /></span>}</span></li>)}
      </ul>
      <LayerFoot><button type="button" className="btn btn-primary" onClick={close}>Close</button></LayerFoot>
    </div>
  );
  return (
    <form data-testid="er-form" onSubmit={(e) => { e.preventDefault(); void go(); }} noValidate>
      <p className="field help" style={{ marginTop: 0 }}>{bulk ? `One request for each of the ${bulk.length} selected controls, each checked on its own.` : target?.label ? <>For <strong>{target.label}</strong>.</> : "Ask a colleague for evidence. They are told in Selvara and by email (the title, the due date and a link only)."}</p>
      {forEngagement ? (
        <div className="field"><label htmlFor="er-title">What is needed <span style={{ color: "var(--bad-ink)" }}>*</span></label>
          <input className="input" id="er-title" maxLength={ER_TITLE.max} placeholder="For example: Q3 board minutes" value={title} onChange={(e) => { setTitle(e.target.value); setErr(""); }} aria-describedby="er-title-help" />
          <p className="field help" id="er-title-help">The request&apos;s title, in the email too. What is submitted is shared with the engagement.</p></div>
      ) : null}
      {pickControl ? (
        <div className="field"><label htmlFor="er-ctl">Control <span style={{ color: "var(--bad-ink)" }}>*</span></label>
          <Select id="er-ctl" value={ctl} onChange={(e) => { setCtl(e.target.value); setErr(""); }}>
            <option value="">Choose a control</option>
            {controls.map((c) => <option key={c.id} value={c.id}>{c.id} {c.title}</option>)}
          </Select></div>
      ) : null}
      <AssigneePicker value={who?.id ?? ""} onChange={(p) => { setWho(p); setErr(""); }} />
      <div className="field"><label htmlFor="er-due">Due date <span style={{ color: "var(--bad-ink)" }}>*</span></label><input className="input" type="date" id="er-due" value={due} min={dayAhead(0)} onChange={(e) => { setDue(e.target.value); setErr(""); }} /></div>
      <div className="field"><label htmlFor="er-ins">Instructions <span style={{ color: "var(--bad-ink)" }}>*</span></label>
        <textarea className="input" id="er-ins" rows={4} maxLength={ER_INSTRUCTIONS.max} value={ins} onChange={(e) => { setIns(e.target.value); setErr(""); }} aria-describedby="er-ins-help" />
        <p className="field help" id="er-ins-help">What to provide and how ({ER_INSTRUCTIONS.min} to {ER_INSTRUCTIONS.max} characters). Shown to the assignee in Selvara, never in the email.</p></div>
      <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={{ fontWeight: 500, marginBottom: 4 }}>Expected file types (optional)</legend>
        <p className="field help" style={{ margin: "0 0 6px" }}>Leave all unticked to accept any type allowed for evidence.</p>
        {TYPE_GROUPS.map((g) => (
          <div key={g.label} style={{ display: "flex", flexWrap: "wrap", gap: "4px 12px", alignItems: "center", marginBottom: 4 }}>
            <span style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)", minWidth: 96 }}>{g.label}</span>
            {g.exts.filter((x) => SURFACE_TYPES.evidence.includes(x)).map((x) => (
              <label key={x} style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: "var(--type-body-sm-size)" }}><input type="checkbox" checked={types.includes(x)} onChange={() => flip(x)} />{x}</label>
            ))}
          </div>
        ))}
      </fieldset>
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span><ErMessage text={err} /></span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void go()}>{busy ? "Sending…" : bulk ? "Request evidence" : "Send request"}</button>
      </LayerFoot>
    </form>
  );
}
