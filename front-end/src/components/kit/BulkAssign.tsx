/* WS3 (decision D6): the dialog of a bulk action on selected rows (assign owner, assign reviewer, start recertification). It collects the
   choice, runs the action (services/bulk.ts: the server applies each record's own rules) and then shows what happened to each record, so a
   partial result is never mistaken for a full one. */
import { useState } from "react";
import { Icon, Select } from "@/components/ui";
import { LayerFoot, type LayerApi } from "@/hooks/useLayer";
import { useMembers } from "@/components/kit/MemberSelect";
import { apiMessage } from "@/components/kit/serverRequests";
import { API_ON, ROLES } from "@/lib/rbac";
import { DATA } from "@/lib/data";
import { REASON_MIN } from "@/lib/rules";
import type { BulkOutcome } from "@/services/bulk";

export interface BulkPick { id: string; name: string }
export interface BulkAssignSpec {
  /** "Assign owner", "Assign reviewer", "Start recertification" */ title: string;
  /** What the selected rows are ("controls"). */ noun: string;
  ids: string[];
  /** A person to pick, with this label ("Owner"); omitted when the action needs none. */ pick?: { label: string; help?: string; demoPeople: string[]; /** only members with one of these roles are offered; omitted: everyone */ roles?: readonly string[] };
  /** A reason of at least REASON_MIN characters (a risk's owner change). */ reason?: boolean;
  /** A name for what is created (an access review). */ name?: { label: string; placeholder: string };
  run: (input: { person: BulkPick | null; reason: string; name: string }) => Promise<BulkOutcome>;
  /** The label of a record id in the outcome list (defaults to the id). */ labelOf?: (id: string) => string;
}
/** The demonstration build's people to pick from (the seeded workforce and the personas); production lists the company's members. */
export const demoPeople = (): string[] => Array.from(new Set<string>([...DATA.people.map((p: { name: string }) => String(p.name)), ...ROLES.filter((r) => r.spaces.includes("ws") && r.tenant).map((r) => r.person)])).sort();
export function openBulkAssign(L: LayerApi, spec: BulkAssignSpec) {
  L.openModal(`${spec.title}: ${spec.ids.length} ${spec.noun}`, (close) => <BulkAssign spec={spec} close={close} toast={L.toast} />);
}

/** The members a picker offers. The server checks the choice again, record by record. */
export const peopleFor = <M extends { role: string }>(pick: { roles?: readonly string[] } | undefined, members: M[]): M[] => (pick?.roles ? members.filter((m) => pick.roles!.includes(m.role)) : members);

function BulkAssign({ spec, close, toast }: { spec: BulkAssignSpec; close: () => void; toast: LayerApi["toast"] }) {
  const members = peopleFor(spec.pick, useMembers());
  const [who, setWho] = useState(""); const [reason, setReason] = useState(""); const [name, setName] = useState("");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const [out, setOut] = useState<BulkOutcome | null>(null);
  const person = (): BulkPick | null => {
    if (!spec.pick) return null;
    if (API_ON) { const m = members.find((x) => x.id === who) ?? null; return m ? { id: m.id, name: m.name } : null; }
    return who ? { id: who, name: who } : null;
  };
  const go = async () => {
    if (busy) return;
    if (spec.pick && !person()) { setErr(`Choose the ${spec.pick.label.toLowerCase()}.`); return; }
    if (spec.reason && reason.trim().length < REASON_MIN) { setErr(`Give a reason of at least ${REASON_MIN} characters.`); return; }
    setBusy(true); setErr("");
    try {
      const o = await spec.run({ person: person(), reason: reason.trim(), name: name.trim() }); setOut(o);
      toast(o.failed ? `${o.done} of ${spec.ids.length} done; ${o.failed} not changed` : `Done for ${o.done} ${spec.noun}`, o.failed ? "info" : "ok");
    } catch (e) { setErr(apiMessage(e, "The action could not be run. Try again.")); }
    setBusy(false);
  };
  if (out) return (
    <div data-testid="bulk-outcome">
      <p style={{ marginTop: 0 }} role="status">{out.done} of {spec.ids.length} {spec.noun} done{out.failed ? `; ${out.failed} not changed` : ""}.</p>
      <ul className="bulk-out" style={{ margin: 0, paddingLeft: 0, listStyle: "none", display: "grid", gap: 6 }}>
        {out.results.map((r) => (
          <li key={r.id} style={{ display: "flex", gap: 6, alignItems: "baseline" }}>
            <Icon name={r.ok ? "check" : "alert"} /><span><strong className="num">{spec.labelOf?.(r.id) ?? r.id}</strong>: {r.ok ? "done" : <span style={{ color: "var(--bad-ink)" }}>not changed. {r.error}</span>}</span>
          </li>
        ))}
      </ul>
      <LayerFoot><button type="button" className="btn btn-primary" onClick={close}>Close</button></LayerFoot>
    </div>
  );
  return (
    <div data-testid="bulk-form">
      <p className="field help" style={{ marginTop: 0 }}>Each of the {spec.ids.length} selected {spec.noun} is checked on its own, with the same rules as changing it one by one; you see the result for each.</p>
      {spec.pick ? (
        <div className="field"><label htmlFor="bulk-who">{spec.pick.label}</label><Select id="bulk-who" value={who} onChange={(e) => { setWho(e.target.value); setErr(""); }} aria-describedby={spec.pick.help ? "bulk-who-help" : undefined}>
          <option value="">Choose a person</option>
          {API_ON ? members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>) : spec.pick.demoPeople.map((p) => <option key={p} value={p}>{p}</option>)}</Select>
          {spec.pick.help ? <p className="field help" id="bulk-who-help">{spec.pick.help}</p> : null}</div>) : null}
      {spec.name ? <div className="field"><label htmlFor="bulk-name">{spec.name.label}</label><input className="input" id="bulk-name" maxLength={120} placeholder={spec.name.placeholder} value={name} onChange={(e) => setName(e.target.value)} /></div> : null}
      {spec.reason ? <div className="field"><label htmlFor="bulk-reason">Reason (at least {REASON_MIN} characters)</label><textarea className="input" id="bulk-reason" rows={2} maxLength={300} value={reason} onChange={(e) => { setReason(e.target.value); setErr(""); }} /></div> : null}
      <p className="field help errmsg" role="alert" style={{ display: err ? "flex" : "none" }}><Icon name="alert" /><span>{err}</span></p>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={go}>{spec.title}</button>
      </LayerFoot>
    </div>
  );
}
