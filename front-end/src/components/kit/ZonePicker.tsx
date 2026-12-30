/* Choosing a time zone (phase 2, WS7): the company's default in Team & Rules and the person's own on Your account. Every IANA zone the
   browser knows, or none (the next choice down applies), with an example of how times will read. The server checks and records the choice. */
import { useState, type ReactNode } from "react";
import { BusyButton, Select } from "@/components/ui";
import { formatInstant } from "@/lib/format";
import { zoneList } from "@/lib/timeZone";

export function ZonePicker({ id, label, value, none, fallback, onSave, disabled, help }: {
  id: string; label: string; value: string | null; /** the "not set" option's words */ none: string; /** the zone used when none is chosen */ fallback: string;
  onSave: (tz: string | null) => Promise<unknown>; disabled?: boolean; help?: ReactNode;
}) {
  const [sel, setSel] = useState(value ?? ""); const [was, setWas] = useState(value); const [sent, setSent] = useState<string | null>(null);
  // the saved zone changed: by this person's own save, a zone chosen since then stays; changed elsewhere, it is shown, so no save replaces it unseen
  if (was !== value) { setWas(value); setSent(null); if (sent !== (value ?? "")) setSel(value ?? ""); }
  const [now] = useState(() => Date.now()); const zones = zoneList();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="field" style={{ margin: 0 }}>
        <label htmlFor={id}>{label}</label>
        <Select id={id} value={sel} disabled={disabled} aria-describedby={`${id}-ex`} onChange={(e) => setSel(e.target.value)}>
          <option value="">{none}</option>
          {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
        </Select>
      </div>
      <p className="field help" id={`${id}-ex`} style={{ margin: 0 }}>Times will read like this: <span className="num">{formatInstant(now, sel || fallback)}</span>{sel ? null : <> ({fallback.replace(/_/g, " ")})</>}.</p>
      {help ? <p className="field help" style={{ margin: 0 }}>{help}</p> : null}
      {disabled ? null : <div><BusyButton className="btn btn-secondary sm" disabled={sel === (value ?? "")} onClick={() => { setSent(sel); return onSave(sel || null); }}>Save time zone</BusyButton></div>}
    </div>
  );
}
