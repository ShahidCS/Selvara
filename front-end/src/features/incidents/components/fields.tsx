/* The form fields of the incidents screens: a text field with its limit, a date with a time in the zone the page uses, and the foot of a dialog.
   The texts of every refusal come from lib/incident*.ts. */
import { useState, type ReactNode } from "react";
import { Icon } from "@/components/ui";
import { LayerFoot, useLayer } from "@/hooks/useLayer";
import { uiMessage } from "@/lib/grcSod";
import { useZone } from "@/lib/timeZone";
import type { Limit } from "@/lib/incidents";
import { zoneText, type Moment } from "../lib/moment";

export const Req = () => <span aria-hidden="true" style={{ color: "var(--bad-ink)" }}> *</span>;

export function ErrorText({ id, text }: { id: string; text: string }) {
  return text ? <p className="field help errmsg" id={id} role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{text}</span></p> : null;
}

export function TextField({ id, label, value, onChange, limit, rows = 3, oneLine, required, help, invalid, errorId, disabled, focus, placeholder }: {
  id: string; label: ReactNode; value: string; onChange: (v: string) => void; limit: Limit; rows?: number; oneLine?: boolean; required?: boolean; help?: ReactNode; invalid?: boolean; errorId?: string; disabled?: boolean; focus?: boolean; placeholder?: string;
}) {
  const by = [help ? `${id}-help` : "", invalid && errorId ? errorId : ""].filter(Boolean).join(" ") || undefined;
  const common = { id, className: "input", value, placeholder, disabled, "aria-required": required || undefined, "aria-invalid": invalid || undefined, "aria-describedby": by, ...(focus ? { "data-focus": true } : {}) };
  return (
    <div className="field" style={{ margin: 0 }}>
      <label htmlFor={id}>{label}{required ? <Req /> : null}</label>
      {oneLine ? <input {...common} maxLength={limit.max} onChange={(e) => onChange(e.target.value)} />
        : <textarea {...common} maxLength={limit.max} rows={rows} style={{ resize: "vertical" }} onChange={(e) => onChange(e.target.value)} />}
      {help ? <p className="field help" id={`${id}-help`} style={{ margin: 0 }}>{help}</p> : null}
    </div>
  );
}

/** A date and a time. The zone is named below the fields, and what is typed is read in that zone. */
export function MomentField({ id, label, value, onChange, required, help, invalid, errorId, disabled }: {
  id: string; label: string; value: Moment; onChange: (m: Moment) => void; required?: boolean; help?: ReactNode; invalid?: boolean; errorId?: string; disabled?: boolean;
}) {
  const tz = useZone(); const [now] = useState(() => Date.now()); const by = [`${id}-zone`, invalid && errorId ? errorId : ""].filter(Boolean).join(" ");
  return (
    <fieldset className="field" style={{ margin: 0, padding: 0, border: 0, minWidth: 0 }} aria-describedby={by}>
      <legend style={{ padding: 0, marginBottom: 5, fontSize: "var(--type-label-md-size)", fontWeight: 500, color: "var(--ink-2)" }}>{label}{required ? <Req /> : null}</legend>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        <input className="input" type="date" id={id} aria-label={`${label}: date`} value={value.day} disabled={disabled} aria-required={required || undefined} aria-invalid={invalid || undefined} style={{ flex: "1 1 150px", width: "auto" }} onChange={(e) => onChange({ ...value, day: e.target.value })} />
        <input className="input" type="time" id={`${id}-time`} aria-label={`${label}: time`} value={value.time} disabled={disabled} aria-required={required || undefined} aria-invalid={invalid || undefined} style={{ flex: "1 1 110px", width: "auto" }} onChange={(e) => onChange({ ...value, time: e.target.value })} />
      </div>
      <p className="field help" id={`${id}-zone`} style={{ margin: "5px 0 0" }}>{zoneText(tz, now)}.{help ? <> {help}</> : null}</p>
    </fieldset>
  );
}

/** The body and the foot of a dialog with several fields. `check` says in words what is wrong before anything is sent; the server's own refusal is shown
 *  in the same place, and what was typed stays. `run` answers what the toast says. */
export function DialogForm({ confirm, danger, check, run, children, error }: { confirm: string; danger?: boolean; check: () => string | null; run: () => Promise<string>; children: (bad: boolean) => ReactNode; /** the id the fields name in errorId */ error: string }) {
  const L = useLayer(); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const go = async () => {
    const no = check(); if (no) { setErr(no); return; }
    setErr(""); setBusy(true);
    try { const said = await run(); L.closeLayer(); L.toast(said); } catch (e) { setErr(uiMessage(e)); setBusy(false); }
  };
  return (
    <>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>{children(!!err)}<ErrorText id={error} text={err} /></div>
      <LayerFoot>
        <button type="button" className="btn btn-secondary" onClick={() => L.closeLayer()}>Cancel</button>
        <button type="button" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} disabled={busy} aria-busy={busy || undefined} onClick={() => void go()}>{confirm}</button>
      </LayerFoot>
    </>
  );
}
