/* The dialogs of one incident. Each sends one operation (lib/incidentApi.ts OpBodies); the service decides again and its refusal is shown in the dialog. */
import { useState } from "react";
import { SelectList } from "@/components/ui";
import { askReason } from "@/components/kit/ReasonDialog";
import type { LayerApi } from "@/hooks/useLayer";
import { DATA } from "@/lib/data";
import { modAllowed } from "@/lib/rbac";
import { useApp } from "@/lib/store";
import { useZone } from "@/lib/timeZone";
import type { IncidentView, MoveView, NoticeView, RequestView } from "@/lib/incidentApi";
import { decisionInputBlock, outcomeText } from "@/lib/incidentDecision";
import { RECIPIENTS, RECIPIENT_LABEL, RULE_HOURS_MAX, SEND_CHANNELS, SEND_NOTE, hoursInText } from "@/lib/incidentRules";
import { ACTION_TITLE, actionInputBlock } from "@/lib/incidentSteps";
import { ACTION_RESTRICTED_WARNING, INC_ID, INCIDENT_TYPES, LIMITS, LINK_LABEL, OUTCOME_KINDS, SEVERITIES, detailsInputBlock, pastBlock, reasonText, textBlock, type BreachOutcome, type IncidentType, type LinkKind, type OutcomeKind, type Recipient, type Severity } from "@/lib/incidents";
import { decideIncidentRequest } from "@/services/incidents";
import type { Run } from "../lib/useIncident";
import { linkKindsFor, optionText, recordOptions } from "../lib/records";
import { momentMs, momentOf, sameMoment, type Moment } from "../lib/moment";
import { DialogForm, MomentField, Req, TextField } from "./fields";

interface P { x: IncidentView; run: Run }
const REASON = { min: LIMITS.reason.min, max: LIMITS.reason.max };
const ROW = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,200px),1fr))", gap: 12 } as const;
const CHECK = { display: "flex", gap: 8, alignItems: "flex-start", minHeight: 28, cursor: "pointer" } as const;
/** The day in so many days, for a due date that starts filled in. */
const dayIn = (days: number, now: number) => new Date(now + days * 86_400_000).toISOString().slice(0, 10);

/* ---------- states ---------- */
/** Moving to another state: at once, or with the text the step asks for. */
export async function moveTo(L: LayerApi, x: IncidentView, run: Run, m: MoveView): Promise<void> {
  if (!m.note) { await run("move", { to: m.to }); L.toast(`${x.id} is now ${m.to}`); return; }
  const back = m.to === "Investigating";
  askReason(L, { title: m.label, label: back ? "Why does it go back?" : m.note, confirm: m.label, min: 10, max: back ? LIMITS.reason.max : LIMITS.note.max, run: async (note) => { await run("move", { to: m.to, note }); return `${x.id} is now ${m.to}`; } });
}
export const askNotIncident = (L: LayerApi, x: IncidentView, run: Run) => askReason(L, { title: "Not an incident", label: "Why is it not an incident?", confirm: "Record as not an incident", danger: true, ...REASON,
  intro: <>{x.id} ends here and cannot be changed afterwards. Whoever reported it is told that it was not an incident.</>, run: async (why) => { await run("not-incident", { why }); return `${x.id} is recorded as not an incident`; } });
function Merge({ x, run }: P) {
  const [into, setInto] = useState(""); const [why, setWhy] = useState(""); const id = into.trim().toUpperCase();
  return (
    <DialogForm confirm="Merge" danger error="im-err" check={() => (!INC_ID.test(id) ? "Enter the number of the other incident, like INC-12." : id === x.id ? "Choose another incident." : reasonText(why))}
      run={async () => { await run("merge", { into: id, why: why.trim() }); return `${x.id} was merged into ${id}`; }}>
      {(bad) => <>
        <p style={{ margin: 0 }}>{x.id} ends here. Its timeline stays, and the work goes on in the other incident.</p>
        <TextField id="im-into" label="Merge into" oneLine required focus placeholder="INC-12" limit={{ min: 5, max: 11 }} value={into} onChange={setInto} invalid={bad && !INC_ID.test(id)} errorId="im-err" help="The number of an open incident that you can see." />
        <TextField id="im-why" label="Why are they the same?" required limit={LIMITS.reason} value={why} onChange={setWhy} invalid={bad && !!reasonText(why)} errorId="im-err" />
      </>}
    </DialogForm>
  );
}
export const askMerge = (L: LayerApi, x: IncidentView, run: Run) => L.openModal(`Merge ${x.id}`, <Merge x={x} run={run} />);
export const askRestrict = (L: LayerApi, x: IncidentView, run: Run) => askReason(L, { title: "Make restricted", label: "", confirm: "Make restricted",
  intro: <>Only Company Admins, the lead and the people named on {x.id} see it from then on. Emails and notifications leave its title out.</>, run: async () => { await run("restrict", {}); return `${x.id} is restricted`; } });
export const askUnrestrict = (L: LayerApi, x: IncidentView, run: Run) => askReason(L, { title: "Lift the restriction", label: "Why can more people see it?", confirm: "Lift the restriction", ...REASON,
  intro: <>Every Process Owner sees {x.id} again.</>, run: async (why) => { await run("unrestrict", { why }); return `${x.id} is no longer restricted`; } });

/* ---------- details ---------- */
function Details({ x, run }: P) {
  const [title, setTitle] = useState(x.title); const [description, setDescription] = useState(x.description); const [severity, setSeverity] = useState<string>(x.severity ?? ""); const [type, setType] = useState<string>(x.type ?? "");
  const changed = { ...(title.trim() !== x.title ? { title: title.trim() } : {}), ...(description.trim() !== x.description ? { description: description.trim() } : {}), ...(severity && severity !== x.severity ? { severity: severity as Severity } : {}), ...(type && type !== x.type ? { type: type as IncidentType } : {}) };
  return (
    <DialogForm confirm="Save details" error="id-err" check={() => detailsInputBlock(changed)} run={async () => { await run("details", changed); return "Details saved"; }}>
      {(bad) => <>
        <TextField id="id-title" label="Title" oneLine required focus limit={LIMITS.title} value={title} onChange={setTitle} invalid={bad && !!textBlock("", title, LIMITS.title)} errorId="id-err" />
        <TextField id="id-desc" label="What happened" required rows={6} limit={LIMITS.description} value={description} onChange={setDescription} invalid={bad && !!textBlock("", description, LIMITS.description)} errorId="id-err" />
        <div style={ROW}>
          <div className="field" style={{ margin: 0 }}><label htmlFor="id-sev">Severity</label><SelectList className="select" id="id-sev" value={severity} onChange={(e) => setSeverity(e.target.value)}>{severity ? null : <option value="">Choose a severity</option>}{SEVERITIES.map((s) => <option key={s}>{s}</option>)}</SelectList></div>
          <div className="field" style={{ margin: 0 }}><label htmlFor="id-type">Type</label><SelectList className="select" id="id-type" value={type} onChange={(e) => setType(e.target.value)}>{type ? null : <option value="">Choose the type</option>}{INCIDENT_TYPES.map((s) => <option key={s}>{s}</option>)}</SelectList></div>
        </div>
      </>}
    </DialogForm>
  );
}
export const askDetails = (L: LayerApi, x: IncidentView, run: Run) => L.openModal(`Edit ${x.id}`, <Details x={x} run={run} />, undefined, { wide: true });
export const askLead = (L: LayerApi, x: IncidentView, run: Run) => { const people = x.people?.lead ?? [];
  askReason(L, { title: x.lead ? "Change the lead" : "Set the lead", label: "", confirm: "Set the lead", selectLabel: "Lead", select: people,
    intro: people.length ? <>The lead runs the incident and is told about every deadline. Somebody who leads it, or led it, never decides the breach question or approves the closure.</> : <>Nobody else in your company can lead this incident. Invite a colleague in Team &amp; Rules.</>,
    run: async (_t, memberId) => { await run("lead", { memberId }); return `${people.find((m) => m.id === memberId)?.name ?? "They"} now lead${people.some((m) => m.id === memberId) ? "s" : ""} ${x.id}`; } }); };
export const askPeople = (L: LayerApi, x: IncidentView, run: Run) => { const people = x.people?.people ?? [];
  askReason(L, { title: "Name somebody", label: "", confirm: "Name them", selectLabel: "Person", select: people, intro: people.length ? <>They can read {x.id}, add notes and fill in the breach assessment. They open it from My Work.</> : <>Everybody who can be named already is.</>,
    run: async (_t, id) => { await run("people", { add: [id] }); return `${people.find((m) => m.id === id)?.name ?? "They"} can now see ${x.id}`; } }); };
export const askUnname = (L: LayerApi, x: IncidentView, run: Run, m: { id: string; name: string }) => askReason(L, { title: `Take ${m.name} off ${x.id}`, label: "", confirm: "Take off", danger: true, focusCancel: true,
  intro: <>{m.name} no longer sees {x.id}, unless their role opens it. Notes they wrote stay.</>, run: async () => { await run("people", { remove: [m.id] }); return `${m.name} is no longer named on ${x.id}`; } });
function Aware({ x, run }: P) {
  const tz = useZone(); const start = momentOf(x.awareAt, tz); const [at, setAt] = useState<Moment>(start); const [why, setWhy] = useState(""); const ms = momentMs(at, tz); const [opened] = useState(() => Date.now());
  const atBlock = (now: number) => pastBlock("The time you became aware", ms, now) ?? (sameMoment(at, start) ? "That is already the time." : ms > x.awareAt ? x.laterAware : null);
  return (
    <DialogForm confirm="Change the time" error="ia-err" check={() => atBlock(Date.now()) ?? reasonText(why)} run={async () => { await run("aware", { at: ms, why: why.trim() }); return "The time was changed, and every deadline with it"; }}>
      {(bad) => <>
        <p style={{ margin: 0 }}>Every deadline counts from this time. A change moves the notices that are not sent yet.</p>
        <MomentField id="ia-at" label="You became aware on" required value={at} onChange={setAt} invalid={bad && !!atBlock(opened)} errorId="ia-err" />
        <TextField id="ia-why" label="Why does it change?" required limit={LIMITS.reason} value={why} onChange={setWhy} invalid={bad && !atBlock(opened)} errorId="ia-err" />
      </>}
    </DialogForm>
  );
}
export const askAware = (L: LayerApi, x: IncidentView, run: Run) => L.openModal("When you became aware", <Aware x={x} run={run} />);
/** Answering whether personal data was involved: a reason where the rule asks for one. */
export const askPersonalData = (L: LayerApi, x: IncidentView, run: Run, answer: "yes" | "no") => { const early = x.status === "Reported" || x.status === "Triage"; const needs = answer === "no" || !early || x.personalData !== "unknown";
  askReason(L, { title: answer === "yes" ? "Personal data was involved" : "No personal data was involved", label: needs ? "Reason" : "", confirm: answer === "yes" ? "Record yes" : "Record no", ...REASON,
    intro: answer === "yes" ? <>A breach decision is then needed before {x.id} can be closed, and the notices of your rules that depend on personal data apply at once: their time runs from when you became aware.</> : <>No breach decision is then needed, and the notices that only depend on personal data are recorded as not needed.</>,
    run: async (why) => { await run("personal-data", { answer, ...(needs ? { why } : {}) }); return "Answer recorded"; } }); };

/* ---------- linked records ---------- */
function LinkRecord({ x, run }: P) {
  const role = useApp((s) => s.role); const kinds = linkKindsFor(role); const [kind, setKind] = useState<LinkKind>(kinds[0] ?? "risk");
  const has = new Set([...x.links.filter((l) => l.kind === kind).map((l) => l.id), ...(kind === "issue" ? x.actions.map((a) => a.id) : [])]);
  const list = recordOptions(kind).filter((o) => !has.has(o.id)); const [pick, setPick] = useState(""); const chosen = list.some((o) => o.id === pick) ? pick : "";
  return (
    <DialogForm confirm="Link" error="il-err" check={() => (chosen ? null : "Choose a record to link.")} run={async () => { await run("attach", { kind, id: chosen }); return `${LINK_LABEL[kind]} linked`; }}>
      {(bad) => <>
        <div className="field" style={{ margin: 0 }}><label htmlFor="il-kind">Kind</label><SelectList className="select" id="il-kind" data-focus value={kind} onChange={(e) => { setKind(e.target.value as LinkKind); setPick(""); }}>{kinds.map((k) => <option key={k} value={k}>{LINK_LABEL[k]}</option>)}</SelectList></div>
        <div className="field" style={{ margin: 0 }}><label htmlFor="il-rec">{LINK_LABEL[kind]}<Req /></label>
          <SelectList className="select" id="il-rec" value={chosen} aria-invalid={bad && !chosen} aria-describedby={bad ? "il-err" : undefined} onChange={(e) => setPick(e.target.value)}><option value="">{list.length ? "Choose one" : "Nothing left to link"}</option>{list.map((o) => <option key={o.id} value={o.id}>{optionText(o)}</option>)}</SelectList></div>
      </>}
    </DialogForm>
  );
}
export const askLink = (L: LayerApi, x: IncidentView, run: Run) => L.openModal("Link a record", <LinkRecord x={x} run={run} />);

/* ---------- the breach decision ---------- */
const TELL: readonly (readonly ["authority" | "people" | "customers", string])[] = [["authority", "The authority"], ["people", "The affected people"], ["customers", "Customers"]];
function Decide({ x, run }: P) {
  const [breach, setBreach] = useState<boolean | null>(null); const [tell, setTell] = useState({ authority: false, people: false, customers: false }); const [reasons, setReasons] = useState("");
  const o = { breach: breach ?? undefined, ...(breach ? tell : { authority: false, people: false, customers: false }) };
  return (
    <DialogForm confirm="Record the decision" error="ib-err" check={() => decisionInputBlock(o, reasons)}
      run={async () => { const a = await run("decide", { outcome: o as BreachOutcome, reasons: reasons.trim() }); return a.status === "Waiting" ? "Sent to a second Company Admin to confirm" : "Decision recorded"; }}>
      {(bad) => <>
        <p style={{ margin: 0 }}>The decision is kept with your name and your reasons. {x.breach.setting === "two" ? "It counts once a second Company Admin has confirmed it. " : ""}You may be asked to confirm that it is you.</p>
        <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }} aria-describedby={bad && breach === null ? "ib-err" : undefined}>
          <legend className="flab" style={{ padding: 0, marginBottom: 6 }}>Is this a personal data breach?<Req /></legend>
          <label style={CHECK}><input type="radio" name="ib-breach" data-focus checked={breach === true} onChange={() => setBreach(true)} /><span>Yes, it is a personal data breach</span></label>
          <label style={CHECK}><input type="radio" name="ib-breach" checked={breach === false} onChange={() => setBreach(false)} /><span>No, it is not</span></label>
        </fieldset>
        {breach ? (
          <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <legend className="flab" style={{ padding: 0, marginBottom: 6 }}>Who has to be told?</legend>
            {TELL.map(([k, label]) => <label key={k} style={CHECK}><input type="checkbox" checked={tell[k]} onChange={(e) => setTell({ ...tell, [k]: e.target.checked })} /><span>{label}</span></label>)}
            <p className="field help" style={{ margin: "4px 0 0" }}>Leave all three empty when nobody has to be told. Say why in your reasons.</p>
          </fieldset>
        ) : null}
        {breach === null ? null : <p className="field help" role="status" style={{ margin: 0 }}>Your decision: {outcomeText(o as BreachOutcome)}</p>}
        <TextField id="ib-why" label="Your reasons" required rows={5} limit={LIMITS.decision} value={reasons} onChange={setReasons} invalid={bad && breach !== null && !!textBlock("", reasons, LIMITS.decision)} errorId="ib-err" help={`At least ${LIMITS.decision.min} characters. Leave out the names of the people affected.`} />
      </>}
    </DialogForm>
  );
}
export const askDecide = (L: LayerApi, x: IncidentView, run: Run) => L.openModal(x.breach.current ? "Decide again" : "Breach decision", <Decide x={x} run={run} />, undefined, { wide: true });
export const askNewDecision = (L: LayerApi, x: IncidentView, run: Run) => askReason(L, { title: "Ask for a new decision", label: "What has changed?", confirm: "Ask", ...REASON,
  intro: <>The people who decide are asked to look at it again. The decision in force stays until they decide.</>, run: async (why) => { await run("ask-decision", { why }); return "They were asked to look at it again"; } });

/* ---------- notices ---------- */
type Commitment = { id?: string; name?: string; detail?: string };
function AddNotice({ x, run }: P) {
  const role = useApp((s) => s.role); const tz = useZone(); const [now] = useState(() => Date.now());
  const [recipient, setRecipient] = useState<Recipient>("customers"); const [name, setName] = useState(""); const [how, setHow] = useState<"hours" | "date" | "none">("hours"); const [hours, setHours] = useState(""); const [due, setDue] = useState<Moment>(() => momentOf(now + 86_400_000, tz)); const [source, setSource] = useState(""); const [from, setFrom] = useState("");
  const commitments = modAllowed(role, "ws", "commitments") ? (DATA.commitments as Commitment[]).filter((c) => c.id) : [];
  const pick = (id: string) => { setFrom(id); const c = commitments.find((k) => k.id === id); if (!c) return; const text = `${c.name ?? ""} ${c.detail ?? ""}`; const h = hoursInText(text); setRecipient("customers"); setName((c.name ?? "").slice(0, LIMITS.noticeName.max)); setSource(text.trim().slice(0, LIMITS.source.max)); if (h) { setHow("hours"); setHours(String(h)); } };
  const body = { recipient, name: name.trim(), hours: how === "hours" && hours.trim() ? Number(hours) : null, dueAt: how === "date" ? momentMs(due, tz) : null, source: source.trim(), ...(from ? { commitmentId: from } : {}) };
  const when = () => (how === "hours" && !(Number.isInteger(body.hours) && body.hours! >= 1 && body.hours! <= RULE_HOURS_MAX) ? `Hours: a whole number from 1 to ${RULE_HOURS_MAX}.` : how === "date" && !(body.dueAt! >= x.awareAt) ? "The deadline: a date and time after you became aware of the incident." : how === "date" && body.dueAt! > x.awareAt + RULE_HOURS_MAX * 3600_000 ? `The deadline: at most ${RULE_HOURS_MAX / 24} days after you became aware of the incident.` : null);
  return (
    <DialogForm confirm="Add the notice" error="in-err" check={() => textBlock("A name", name, LIMITS.noticeName) ?? when() ?? textBlock("The source", source, LIMITS.source)} run={async () => { await run("notice", body); return "Notice added"; }}>
      {(bad) => <>
        {commitments.length ? <div className="field" style={{ margin: 0 }}><label htmlFor="in-from">From a customer commitment</label><SelectList className="select" id="in-from" value={from} onChange={(e) => pick(e.target.value)}><option value="">None</option>{commitments.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</SelectList></div> : null}
        <div style={ROW}>
          <div className="field" style={{ margin: 0 }}><label htmlFor="in-who">Who is told<Req /></label><SelectList className="select" id="in-who" value={recipient} onChange={(e) => setRecipient(e.target.value as Recipient)}>{RECIPIENTS.map((r) => <option key={r} value={r}>{RECIPIENT_LABEL[r]}</option>)}</SelectList></div>
          <TextField id="in-name" label="Name" oneLine required focus limit={LIMITS.noticeName} placeholder="e.g. Notice to Northwind" value={name} onChange={setName} invalid={bad && !!textBlock("", name, LIMITS.noticeName)} errorId="in-err" />
        </div>
        <div style={ROW}>
          <div className="field" style={{ margin: 0 }}><label htmlFor="in-how">Deadline</label><SelectList className="select" id="in-how" value={how} onChange={(e) => setHow(e.target.value as typeof how)}><option value="hours">Hours after you became aware</option><option value="date">A date and time</option><option value="none">No fixed time</option></SelectList></div>
          {how === "hours" ? <div className="field" style={{ margin: 0 }}><label htmlFor="in-hours">Hours<Req /></label><input className="input" id="in-hours" type="number" min={1} max={RULE_HOURS_MAX} step={1} value={hours} onChange={(e) => setHours(e.target.value)} aria-invalid={bad && !!when()} aria-describedby={bad ? "in-err" : undefined} /></div> : null}
        </div>
        {how === "date" ? <MomentField id="in-due" label="Send it by" required value={due} onChange={setDue} invalid={bad && !!when()} errorId="in-err" /> : null}
        <TextField id="in-src" label="Where it comes from" oneLine required limit={LIMITS.source} placeholder="e.g. Contract with Northwind, clause 9" value={source} onChange={setSource} invalid={bad && !!textBlock("", source, LIMITS.source)} errorId="in-err" />
        <p className="field help" style={{ margin: 0 }}>{SEND_NOTE}</p>
      </>}
    </DialogForm>
  );
}
export const askNotice = (L: LayerApi, x: IncidentView, run: Run) => L.openModal("Add a notice", <AddNotice x={x} run={run} />, undefined, { wide: true });
function Sent({ x, run, n }: P & { n: NoticeView }) {
  const role = useApp((s) => s.role); const tz = useZone(); const [at, setAt] = useState<Moment>(() => momentOf(Date.now(), tz)); const [channel, setChannel] = useState<string>(SEND_CHANNELS[0]); const [other, setOther] = useState(""); const [reference, setReference] = useState(""); const [note, setNote] = useState(""); const [ev, setEv] = useState("");
  const evidence = modAllowed(role, "ws", "evidence") ? (DATA.evidence as { id: string; name: string }[]) : []; const typed = momentMs(at, tz); const ms = typed < x.awareAt && x.awareAt - typed < 60_000 ? x.awareAt : typed; /* the same minute: seconds are not typed */ const [opened] = useState(() => Date.now()); const by = channel === "Other" ? other.trim() : channel;
  const atBlock = (now: number) => pastBlock("The time it was sent", ms, now, { at: x.awareAt, what: "the time you became aware of the incident" });
  return (
    <DialogForm confirm={n.sends.length ? "Record it" : "Record as sent"} error="is-err" check={() => atBlock(Date.now()) ?? textBlock("How it was sent", by, LIMITS.channel)}
      run={async () => { await run("notice-sent", { noticeId: n.id, sentAt: ms, channel: by, reference: reference.trim(), note: note.trim(), ...(ev ? { evidenceId: ev } : {}) }); return "Recorded as sent"; }}>
      {(bad) => <>
        <p style={{ margin: 0 }}>{SEND_NOTE}</p>
        <MomentField id="is-at" label="Sent on" required value={at} onChange={setAt} invalid={bad && !!atBlock(opened)} errorId="is-err" />
        <div style={ROW}>
          <div className="field" style={{ margin: 0 }}><label htmlFor="is-how">How<Req /></label><SelectList className="select" id="is-how" value={channel} onChange={(e) => setChannel(e.target.value)}>{SEND_CHANNELS.map((c) => <option key={c}>{c}</option>)}</SelectList></div>
          {channel === "Other" ? <TextField id="is-other" label="In which way" oneLine required limit={LIMITS.channel} value={other} onChange={setOther} invalid={bad && !!textBlock("", other, LIMITS.channel)} errorId="is-err" /> : null}
          <TextField id="is-ref" label="Reference (optional)" oneLine limit={LIMITS.reference} placeholder="e.g. a case number" value={reference} onChange={setReference} />
        </div>
        {evidence.length ? <div className="field" style={{ margin: 0 }}><label htmlFor="is-ev">Evidence (optional)</label><SelectList className="select" id="is-ev" value={ev} onChange={(e) => setEv(e.target.value)}><option value="">None</option>{evidence.map((e) => <option key={e.id} value={e.id}>{optionText({ id: e.id, name: e.name })}</option>)}</SelectList></div> : null}
        <TextField id="is-note" label="Note (optional)" limit={LIMITS.sendNote} value={note} onChange={setNote} />
      </>}
    </DialogForm>
  );
}
export const askSent = (L: LayerApi, x: IncidentView, run: Run, n: NoticeView) => L.openModal(n.sends.length ? `Another notice: ${n.name}` : `Sent: ${n.name}`, <Sent x={x} run={run} n={n} />, undefined, { wide: true });
export const askWaive = (L: LayerApi, run: Run, n: NoticeView) => askReason(L, { title: "Not needed", label: "Why is it not needed?", confirm: "Record as not needed", danger: true, ...REASON, intro: <>The notice &ldquo;{n.name}&rdquo; is then settled. Your name and reason stay with it.</>,
  run: async (why) => { await run("notice-waive", { noticeId: n.id, why }); return "Recorded as not needed"; } });

/* ---------- the review and closing ---------- */
function Action({ x, run }: P) {
  const [now] = useState(() => Date.now()); const owners = x.people?.owners ?? []; const [title, setTitle] = useState(""); const [severity, setSeverity] = useState<Severity>(x.severity ?? "Medium"); const [ownerId, setOwner] = useState(owners[0]?.id ?? ""); const [dueDate, setDue] = useState(() => dayIn(14, now));
  const body = { title: title.trim(), severity, ownerId, dueDate };
  return (
    <DialogForm confirm="Create the action" error="iac-err" check={() => actionInputBlock(body)} run={async () => { const a = await run("action", body); return `Issue ${a.issueId} created`; }}>
      {(bad) => <>
        {x.restricted ? <div className="banner warn" role="note">{ACTION_RESTRICTED_WARNING}</div> : <p style={{ margin: 0 }}>The action becomes an issue, with {x.id} as its source.</p>}
        <TextField id="iac-title" label="What has to be done" oneLine required focus limit={ACTION_TITLE} value={title} onChange={setTitle} invalid={bad && !!textBlock("", title, ACTION_TITLE)} errorId="iac-err" />
        <div style={ROW}>
          <div className="field" style={{ margin: 0 }}><label htmlFor="iac-who">Who does it<Req /></label><SelectList className="select" id="iac-who" value={ownerId} onChange={(e) => setOwner(e.target.value)}>{owners.length ? null : <option value="">Nobody to choose</option>}{owners.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</SelectList></div>
          <div className="field" style={{ margin: 0 }}><label htmlFor="iac-sev">Severity</label><SelectList className="select" id="iac-sev" value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>{SEVERITIES.map((s) => <option key={s}>{s}</option>)}</SelectList></div>
          <div className="field" style={{ margin: 0 }}><label htmlFor="iac-due">Due date<Req /></label><input className="input" type="date" id="iac-due" value={dueDate} onChange={(e) => setDue(e.target.value)} aria-invalid={bad && !dueDate} aria-describedby={bad ? "iac-err" : undefined} /></div>
        </div>
      </>}
    </DialogForm>
  );
}
export const askAction = (L: LayerApi, x: IncidentView, run: Run) => L.openModal("Create an action", <Action x={x} run={run} />, undefined, { wide: true });
function Close({ x, run }: P) {
  const [kind, setKind] = useState<OutcomeKind>("Resolved"); const [text, setText] = useState("");
  return (
    <DialogForm confirm="Ask to close" error="ic-err" check={() => textBlock("The outcome", text, LIMITS.outcome)} run={async () => { await run("close", { kind, text: text.trim() }); return "Sent to a second person to approve"; }}>
      {(bad) => <>
        <p style={{ margin: 0 }}>A second person checks the record and closes it. Until they decide, nothing else on {x.id} can change.</p>
        <div className="field" style={{ margin: 0 }}><label htmlFor="ic-kind">Outcome</label><SelectList className="select" id="ic-kind" value={kind} onChange={(e) => setKind(e.target.value as OutcomeKind)}>{OUTCOME_KINDS.map((k) => <option key={k}>{k}</option>)}</SelectList></div>
        <TextField id="ic-text" label="How it ended" required focus rows={5} limit={LIMITS.outcome} value={text} onChange={setText} invalid={bad} errorId="ic-err" />
      </>}
    </DialogForm>
  );
}
export const askClose = (L: LayerApi, x: IncidentView, run: Run) => L.openModal(`Ask to close ${x.id}`, <Close x={x} run={run} />, undefined, { wide: true });

/* ---------- requests ---------- */
const DONE = { approve: "Approved", reject: "Rejected", withdraw: "Request withdrawn" } as const;
const ASK = { approve: "Approve", reject: "Reject", withdraw: "Withdraw the request" } as const;
/** Approving, rejecting or withdrawing a request of this module. */
export const askRequest = (L: LayerApi, q: RequestView, d: keyof typeof ASK) => askReason(L, { title: `${ASK[d]}: ${q.title}`, label: d === "withdraw" ? "" : "Reason", confirm: ASK[d], danger: d !== "approve", min: 10, max: 300, focusCancel: d === "withdraw",
  intro: d === "approve" ? <>Your name and reason are kept with the record.</> : d === "reject" ? <>{q.what.kind === "rule" ? <>Nothing changes. {q.requestedBy} is told why.</> : <>{q.what.kind === "close" ? "The incident stays open." : "The decision does not count."} {q.requestedBy} is told that you rejected it. Your reason is kept on the incident.</>}</> : <>Nobody decides it any more. You can ask again later.</>,
  run: async (reason) => { await decideIncidentRequest(q.id, d, reason); return DONE[d]; } });
