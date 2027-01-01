/* The company's notification rules: what has to be sent to whom, and by when. A rule has an effect once a second person confirmed it. The examples from
   public law are a start to write one; Selvara never says that one applies. */
import { useState } from "react";
import { CardGrid, Chip, Empty, Icon, Page, SelectList, StatusChip, When } from "@/components/ui";
import { askReason } from "@/components/kit/ReasonDialog";
import { useLayer, type LayerApi } from "@/hooks/useLayer";
import type { RuleView } from "@/lib/incidentApi";
import { GOVERNANCE, type EnumDef } from "@/lib/governance";
import { BREACH_SETTING, BREACH_SETTINGS, type BreachSetting } from "@/lib/incidentDecision";
import { RECIPIENTS, RECIPIENT_LABEL, REMINDER_NOTE, RULES_NOTE, RULE_HOURS_MAX, RULE_TEMPLATES, RULE_WHO, TEMPLATE_NOTE, hoursText, ruleContent, ruleInputBlock, ruleWhen, type RuleContent } from "@/lib/incidentRules";
import { LIMITS, SEVERITIES, textBlock, type Recipient, type Severity } from "@/lib/incidents";
import { bumpData, useData } from "@/lib/store";
import { addRule, changeRule, decideIncidentRequest, demoBreachSetting, incidentsModule, setDemoBreachSetting } from "@/services/incidents";
import { DialogForm, Req, TextField } from "./fields";
import { ListPage } from "./ListPage";
import { Acts, RequestCard } from "./parts";

const EMPTY: RuleContent = { name: "", recipient: "authority", recipientName: "", hours: null, personalData: true, minSeverity: null, source: "" };
const ROW = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,200px),1fr))", gap: 12 } as const;
function RuleForm({ start, id, example }: { start: RuleContent; id?: string; example?: string }) {
  const [f, setF] = useState(start); const [hours, setHours] = useState(start.hours === null ? "" : String(start.hours)); const set = (p: Partial<RuleContent>) => setF((x) => ({ ...x, ...p }));
  const body: RuleContent = { ...f, name: f.name.trim(), recipientName: f.recipientName.trim(), source: f.source.trim(), hours: hours.trim() ? Number(hours) : null };
  return (
    <DialogForm confirm="Save as draft" error="nr-err" check={() => ruleInputBlock(body)} run={async () => { if (id) await changeRule(id, "edit", body); else await addRule(body); bumpData(); return "Saved as a draft. Send it for confirmation when it is ready."; }}>
      {(bad) => <>
        {example ? <div className="banner warn" role="note">{TEMPLATE_NOTE}</div> : null}
        <TextField id="nr-name" label="Name" oneLine required focus limit={LIMITS.noticeName} placeholder="e.g. Tell our insurer" value={f.name} onChange={(name) => set({ name })} invalid={bad && !!textBlock("", f.name, LIMITS.noticeName)} errorId="nr-err" />
        <div style={ROW}>
          <div className="field" style={{ margin: 0 }}><label htmlFor="nr-who">Who is told<Req /></label><SelectList className="select" id="nr-who" value={f.recipient} onChange={(e) => set({ recipient: e.target.value as Recipient })}>{RECIPIENTS.map((r) => <option key={r} value={r}>{RECIPIENT_LABEL[r]}</option>)}</SelectList></div>
          <TextField id="nr-rname" label="Their name" oneLine required limit={LIMITS.noticeName} placeholder="e.g. Insurer" value={f.recipientName} onChange={(recipientName) => set({ recipientName })} errorId="nr-err" />
          <div className="field" style={{ margin: 0 }}><label htmlFor="nr-hours">Hours after you became aware</label><input className="input" id="nr-hours" type="number" min={1} max={RULE_HOURS_MAX} step={1} value={hours} onChange={(e) => setHours(e.target.value)} aria-describedby="nr-hours-help" /><p className="field help" id="nr-hours-help" style={{ margin: 0 }}>Leave it empty when there is no fixed time.</p></div>
        </div>
        <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: "flex", flexDirection: "column", gap: 10 }}>
          <legend className="flab" style={{ padding: 0, marginBottom: 6 }}>It applies when<Req /></legend>
          <label style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 28, cursor: "pointer" }}><input type="checkbox" checked={f.personalData} onChange={(e) => set({ personalData: e.target.checked })} /><span>Personal data is, or may be, involved</span></label>
          <div className="field" style={{ margin: 0, maxWidth: 320 }}><label htmlFor="nr-sev">{f.personalData ? "Or from this severity" : "From this severity"}</label><SelectList className="select" id="nr-sev" value={f.minSeverity ?? ""} onChange={(e) => set({ minSeverity: (e.target.value || null) as Severity | null })}><option value="">No severity</option>{SEVERITIES.map((s) => <option key={s} value={s}>{s === "Critical" ? s : `${s} or higher`}</option>)}</SelectList></div>
        </fieldset>
        <TextField id="nr-src" label="Where it comes from" oneLine required limit={LIMITS.source} placeholder="e.g. the insurance policy, section 4" value={f.source} onChange={(source) => set({ source })} invalid={bad && !!textBlock("", f.source, LIMITS.source)} errorId="nr-err" />
      </>}
    </DialogForm>
  );
}
const openForm = (L: LayerApi, title: string, start: RuleContent, id?: string, example?: string) => L.openModal(title, <RuleForm start={start} id={id} example={example} />, undefined, { wide: true });

const Content = ({ r }: { r: RuleContent }) => (
  <dl className="meta-grid lstart"><dt>Tell</dt><dd>{r.recipientName || RECIPIENT_LABEL[r.recipient]}{r.recipientName && r.recipientName !== RECIPIENT_LABEL[r.recipient] ? <span className="cell-sub">{RECIPIENT_LABEL[r.recipient]}</span> : null}</dd><dt>Within</dt><dd>{hoursText(r.hours)}</dd><dt>When</dt><dd>{ruleWhen(r).replace(/^./, (c) => c.toUpperCase())}</dd><dt>Comes from</dt><dd>{r.source}</dd></dl>
);
function Rule({ r }: { r: RuleView }) {
  const L = useLayer(); const draft = r.draft; const retired = r.status === "Retired"; const start = ruleContent(draft ?? r);
  const ask = (title: string, intro: string, confirm: string, op: "submit" | "retire" | "discard", said: string) => () => askReason(L, { title, label: "", intro, confirm, danger: op !== "submit", focusCancel: op !== "submit", run: async () => { await changeRule(r.id, op, {}); return said; } });
  return (
    <section className="card" aria-labelledby={`rule-${r.id}`} data-testid="incident-rule">
      <div className="c-head"><h3 id={`rule-${r.id}`}>{r.name}</h3><span className="tag num">{r.id}</span><div className="r"><StatusChip s={r.status} /></div></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Content r={r} />
        {r.confirmedBy ? <p className="field help" style={{ margin: 0 }}>{retired ? "Retired" : `Version ${r.version}, confirmed`} by {r.confirmedBy}{r.confirmedAt ? <>, <When at={r.confirmedAt} /></> : null}</p> : null}
        {draft ? <div className="panel-soft"><div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><strong>New version</strong><StatusChip s={draft.status} /></div><p className="field help" style={{ margin: 0 }}>{draft.name}. The rule above stays in force until this version is confirmed.</p><Content r={draft} /></div> : null}
        {r.editors.length ? <p className="field help" style={{ margin: 0 }}>Written or changed by {r.editors.join(", ")}. Somebody else confirms it.</p> : null}
        {r.request ? <RequestCard q={r.request}><p style={{ margin: 0 }}>{r.request.what.kind === "rule" && r.request.what.retire ? "Retire this rule. It then no longer creates notices." : "Put this version in force. It then creates notices for new and open incidents."}</p></RequestCard> : null}
        {retired || r.request ? null : <Acts acts={[
          r.status === "Draft" || draft ? { label: "Send for confirmation", name: `Send for confirmation: ${r.name}`, icon: "check", primary: true, why: r.can.submit, run: ask("Send for confirmation", "A second person reads it and confirms it. You cannot change it while it waits.", "Send", "submit", "Sent for confirmation") } : null,
          { label: draft || r.status === "Draft" ? "Edit draft" : "Change", name: `${draft || r.status === "Draft" ? "Edit draft" : "Change"}: ${r.name}`, icon: "edit", why: r.can.edit, run: () => openForm(L, `Change ${r.id}`, start, r.id) },
          r.status === "Draft" || draft ? { label: "Discard draft", name: `Discard draft: ${r.name}`, icon: "trash", why: r.can.discard, run: ask("Discard draft", r.status === "Draft" ? "The draft is removed." : "The draft is removed. The rule in force stays.", "Discard", "discard", "Draft discarded") } : null,
          r.status === "In force" ? { label: "Retire", name: `Retire: ${r.name}`, icon: "archive", why: r.can.retire, run: ask("Retire this rule", "A second person confirms it. The rule then creates no more notices; notices that exist stay.", "Ask to retire", "retire", "Sent for confirmation") } : null,
        ]} />}
      </div>
    </section>
  );
}

const SETTING = GOVERNANCE.find((d) => d.key === BREACH_SETTING) as EnumDef;
const choice = (v: BreachSetting) => SETTING.options.find((o) => o.value === v)?.label ?? v;
/** The demonstration only: production changes this in Team & Rules, Governance. */
function DemoSetting() {
  const L = useLayer(); const s = demoBreachSetting(); if (!s) return null; const q = s.pending;
  const change = () => askReason(L, { title: "Who decides a breach", label: "Why does it change?", confirm: "Change", min: 10, max: 300, selectLabel: "Who decides", select: BREACH_SETTINGS.filter((v) => v !== s.value).map((v) => ({ id: v, name: choice(v) })),
    intro: SETTING.help, run: async (why, to) => { const a = await setDemoBreachSetting(to as BreachSetting, why); return a.applied ? "Changed" : "Sent to a second Company Admin to confirm"; } });
  const settle = (d: "approve" | "reject" | "withdraw", said: string, confirm: string) => () => askReason(L, { title: `${confirm}: who decides a breach`, label: d === "withdraw" ? "" : "Reason", confirm, danger: d !== "approve", focusCancel: d === "withdraw", intro: q ? <>New setting: {q.label}</> : null, run: async (reason) => { await decideIncidentRequest(q!.id, d, reason); return said; } });
  return <><p style={{ margin: 0 }}>Setting: <strong>{choice(s.value)}</strong></p>
    {q ? <div className="panel-soft"><div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><strong>{q.label}</strong><StatusChip s="Waiting for confirmation" /></div><p className="field help" style={{ margin: 0 }}>Asked by {q.requestedBy}: {q.reason}</p>
      {q.mine ? <Acts acts={[{ label: "Withdraw", why: null, run: settle("withdraw", "Request withdrawn", "Withdraw") }]} /> : <Acts acts={[{ label: "Approve", icon: "check", primary: true, why: q.block, run: settle("approve", "Approved", "Approve") }, { label: "Reject", why: q.block, run: settle("reject", "Rejected", "Reject") }]} />}</div>
      : <Acts acts={[{ label: "Change who decides", icon: "edit", why: s.block, run: change }]} />}</>;
}

export function RulesPage() {
  useData(); const L = useLayer(); const m = incidentsModule();
  if (!m) return <ListPage title="Notification rules" />;
  const live = m.rules.filter((r) => r.status !== "Retired"), retired = m.rules.filter((r) => r.status === "Retired");
  return (
    <Page title="Notification rules" back={{ href: "/ws/incidents", label: "Incidents" }} sub="Whom your company tells about an incident, and by when."
      acts={m.can.addRule ? null : <button className="btn btn-primary" onClick={() => openForm(L, "New notification rule", EMPTY)}><Icon name="plus" />New rule</button>}>
      <div className="scroll rec-scroll" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="banner warn" role="note"><p style={{ margin: 0 }}><strong>{RULES_NOTE}</strong></p><p style={{ margin: "6px 0 0" }}>{REMINDER_NOTE}</p></div>
        {m.can.addRule ? <p className="field help inc-lock"><Icon name="lock" /><span>New rule: {m.can.addRule}</span></p> : null}
        <section aria-labelledby="ir-own"><h2 id="ir-own" className="inc-h2">Your rules</h2><p className="field help" style={{ margin: "0 0 10px" }}>A rule works once {RULE_WHO[m.tier]} who did not write it has confirmed it.</p>
          {live.length ? <CardGrid cols={2}>{live.map((r) => <Rule key={r.id} r={r} />)}</CardGrid> : <Empty icon="bell" title="No rules yet">Write one, or start from an example below.</Empty>}</section>
        <section className="card" aria-labelledby="ir-who"><div className="c-head"><h2 id="ir-who">Who decides a breach</h2></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}><p style={{ margin: 0 }}>{m.breach.text}</p><DemoSetting /></div></section>
        <section aria-labelledby="ir-ex"><h2 id="ir-ex" className="inc-h2">Examples from public law</h2><p className="field help" style={{ margin: "0 0 10px" }}>{TEMPLATE_NOTE} An example has no effect until you save it as a rule and somebody else confirms it.</p>
          <CardGrid cols={2}>{RULE_TEMPLATES.map((t) => (
            <section key={t.id} className="card" aria-labelledby={`tpl-${t.id}`}><div className="c-head"><h3 id={`tpl-${t.id}`}>{t.name}</h3><div className="r"><Chip cls="neutral" icon="info">Example</Chip></div></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <p style={{ margin: 0 }}>{t.about}</p><Content r={t} />
              {m.can.addRule ? null : <div><button className="btn btn-secondary sm" aria-label={`Use this example: ${t.name}`} onClick={() => openForm(L, "New notification rule", ruleContent(t), undefined, t.id)}>Use this example</button></div>}
            </div></section>))}</CardGrid></section>
        {retired.length ? <section aria-labelledby="ir-old"><h2 id="ir-old" className="inc-h2">Retired rules</h2><CardGrid cols={2}>{retired.map((r) => <Rule key={r.id} r={r} />)}</CardGrid></section> : null}
      </div>
    </Page>
  );
}
