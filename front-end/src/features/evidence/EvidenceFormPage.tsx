import { RECORD_TITLE_MAX } from "@/lib/rulesWs";
import { useRecordField } from "@/hooks/useRecordField";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Empty, Icon, FormActions, FormMessage, FormSection, Page, Select } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";
import { getMe } from "@/lib/audit";
import { bumpData, useApp, useData } from "@/lib/store";
import { DATA } from "@/lib/data";
import { useGo } from "@/lib/route";
import { clampText } from "@/lib/security";
import { EVIDENCE_KINDS, evidenceKindOf } from "@/lib/rulesWs";
import { FAIL_MSG, uiMessage } from "@/lib/grcSod";
import * as svc from "@/features/evidence/services/evidence";
import { Req } from "./EvidenceForms";

/** Add (`/ws/evidence/new`) and edit (`/ws/evidence/:id/edit`) as a page. Same fields, validation and service calls as the dialog it replaces. */
export function EvidenceFormPage({ id }: { id?: string }) {
  useData(); useApp((s) => s.role);
  const L = useLayer(); const go = useGo();
  const e = id ? svc.findEvidence(id) : undefined;
  const init = { name: e ? String(e.name) : "", type: e ? String(e.type) : svc.EVIDENCE_TYPES[0], kind: e ? evidenceKindOf({ kind: e.kind as string | undefined, type: String(e.type) }) : "other", note: e ? String(e.note ?? "") : "", controls: e && Array.isArray(e.controls) ? (e.controls as string[]) : [] };
  const [name, setName] = useRecordField(e, init.name); const [type, setType] = useRecordField(e, init.type); const [kind, setKind] = useRecordField<string>(e, init.kind); const [note, setNote] = useRecordField(e, init.note);
  const [controls, setControls] = useRecordField<string[]>(e, init.controls);
  const linkable = [...DATA.controls, ...DATA.archivedControls.filter((c) => init.controls.includes(c.id))]; // BP-015: a link to an archived control may stay or go; none is added
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const dirty = !busy && (name !== init.name || type !== init.type || kind !== init.kind || note !== init.note || controls.join() !== init.controls.join());
  const { allowLeave } = useUnsavedGuard(dirty, L);
  const ref = useRef<HTMLInputElement>(null); useEffect(() => { ref.current?.focus(); }, []);
  const list = "/ws/evidence";
  const back = { href: id ? `${list}/${encodeURIComponent(id)}` : list, label: id ? "Evidence item" : "Evidence" };
  if (id && !e) return <Page title="Evidence not found" back={{ href: list, label: "Evidence" }}><Empty icon="evidence" title="No such evidence">There is no evidence with the ID &ldquo;{id}&rdquo;.</Empty></Page>;
  const denied = svc.whyCannotWrite();
  if (denied) return <Page title={id ? "Edit evidence" : "Add evidence"} back={back}><Empty icon="evidence" title="You cannot do this">{denied}</Empty></Page>;
  const by = e ? e.by : getMe().name; // collector is always the signed-in person; it cannot be typed or edited

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    const n = clampText(name, 160);
    if (!n) { setErr("Name is required."); return; }
    const t = svc.EVIDENCE_TYPES.includes(type) ? type : svc.EVIDENCE_TYPES[0]; // enum check
    setBusy(true);
    try {
      if (id) { await svc.updateEvidence(id, { name: n, type: t, kind, note: clampText(note, 2000), controls }); allowLeave(); L.toast("Changes saved"); bumpData(); go(`${list}/${encodeURIComponent(id)}`); }
      else { const r = await svc.createEvidence({ name: n, type: t, kind, note: clampText(note, 2000), controls }); allowLeave(); L.toast("Evidence added"); bumpData(); go(`${list}/${encodeURIComponent(r.id)}`); }
    } catch (x) { setBusy(false); setErr(""); L.toast(uiMessage(x) || FAIL_MSG, false); }
  };
  return (
    <Page title={id ? "Edit evidence" : "Add evidence"} sub={id ? e?.name : "Then attach the file and request a review from its page."} back={back}>
      <div className="scroll rec-scroll"><form className="rec-form" onSubmit={submit} noValidate>
        <FormSection n={1} title="Evidence" note="What it is and what kind of record.">
          <div className="field"><label htmlFor="ev-name">Name <Req /></label><input ref={ref} className="input" id="ev-name" maxLength={RECORD_TITLE_MAX} value={name} onChange={(x) => setName(x.target.value)} placeholder="e.g. Access review Q4 sign-off" aria-invalid={!!err} aria-describedby={err ? "ev-err" : undefined} /></div>
          <div className="field"><label htmlFor="ev-type">Type</label><Select id="ev-type" value={type} onChange={(x) => setType(x.target.value)}>{svc.EVIDENCE_TYPES.map((t) => <option key={t}>{t}</option>)}</Select></div>
          <div className="field"><label htmlFor="ev-kind">Kind</label><Select id="ev-kind" value={kind} aria-describedby="ev-kind-help" onChange={(x) => setKind(x.target.value)}>{EVIDENCE_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</Select>
            <p className="field help" id="ev-kind-help">How long accepted evidence counts depends on its kind (Team &amp; Rules › Governance, Evidence).</p></div>
        </FormSection>
        <FormSection n={2} title="Controls it supports" note="A control's owner can set it to Pass only with evidence linked here and accepted by someone else. Changing the links sends accepted evidence back to review, and a Pass that rests on it stops counting.">
          <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}><legend className="vh">Controls it supports</legend>
            <div className="scroll" style={{ maxHeight: 220, border: "1px solid var(--line)", borderRadius: 8, padding: "6px 10px" }}>
              {linkable.length ? linkable.map((c) => (
                <label key={c.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "3px 0" }}>
                  <input type="checkbox" id={`ev-ctl-${c.id}`} checked={controls.includes(c.id)} onChange={(x) => setControls(x.target.checked ? [...controls, c.id] : controls.filter((k) => k !== c.id))} />
                  <span className="num">{c.id}</span> {c.title}{c.archived ? <span className="tag"><Icon name="archive" /> Archived</span> : null}
                </label>
              )) : <p className="field help" style={{ margin: 0 }}>No controls yet.</p>}
            </div>
          </fieldset>
        </FormSection>
        <FormSection n={3} title="Collection and notes" note="Who collected it and anything a reviewer should know.">
          <div className="field"><label htmlFor="ev-by">Collected by</label><input className="input" id="ev-by" value={by} readOnly aria-describedby="ev-by-h" /><p className="field help" id="ev-by-h">Set automatically. A reviewer other than the collector must accept the evidence.</p></div>
          <div className="field"><label htmlFor="ev-note">Notes</label><textarea className="input" id="ev-note" rows={4} maxLength={2000} style={{ resize: "vertical" }} value={note} onChange={(x) => setNote(x.target.value)} /></div>
        </FormSection>
        {err ? <FormMessage id="ev-err">{err}</FormMessage> : null}
        <FormActions><button type="button" className="btn btn-secondary" onClick={() => go(back.href)}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy}>{id ? "Save changes" : "Add evidence"}</button></FormActions>
      </form></div>
    </Page>
  );
}
