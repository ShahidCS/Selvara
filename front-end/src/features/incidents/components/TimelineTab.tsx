import { useState } from "react";
import { BusyButton, Empty, Icon, When } from "@/components/ui";
import { attempt } from "@/components/kit/sodKit";
import { useLayer } from "@/hooks/useLayer";
import { uiMessage } from "@/lib/grcSod";
import type { EventView, IncidentView } from "@/lib/incidentApi";
import { LIMITS, noteInputBlock } from "@/lib/incidents";
import { useZone } from "@/lib/timeZone";
import { unlessTyped } from "@/lib/unlessTyped";
import { openIncident } from "@/services/incidents";
import type { Run } from "../lib/useIncident";
import { useUnsaved } from "../lib/unsaved";
import { momentMs, type Moment } from "../lib/moment";
import { ErrorText, MomentField, TextField } from "./fields";

const NO_TIME: Moment = { day: "", time: "" };
function AddNote({ x, run }: { x: IncidentView; run: Run }) {
  const L = useLayer(); const tz = useZone(); const [text, setText] = useState(""); const [when, setWhen] = useState<Moment>(NO_TIME); const [err, setErr] = useState(""); const [earlier, setEarlier] = useState(false);
  useUnsaved("note", !!text.trim());
  const add = async () => {
    const at = earlier ? momentMs(when, tz) : null; const no = noteInputBlock({ text, occurredAt: at }, Date.now()); if (no) { setErr(no); return; }
    setErr(""); const sent = when;
    try { await run("note", { text: text.trim(), ...(at === null ? {} : { occurredAt: at }) }); setText(unlessTyped(text, "")); setWhen(unlessTyped(sent, NO_TIME)); setEarlier(false); L.toast("Note added"); } catch (e) { setErr(uiMessage(e)); }
  };
  if (x.can.note) return x.next ? <p className="field help inc-lock"><Icon name="lock" /><span>{x.can.note}</span></p> : null;
  return (
    <section className="card"><div className="c-head"><h2>Add a note</h2></div><div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <TextField id="it-note" label="Note" limit={LIMITS.note} value={text} onChange={(v) => { setText(v); setErr(""); }} invalid={!!err} errorId="it-err" help="What was found, done or agreed. A note cannot be changed or deleted afterwards." />
      <label style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 28, cursor: "pointer" }}><input type="checkbox" checked={earlier} onChange={(e) => setEarlier(e.target.checked)} /><span>It happened at an earlier time</span></label>
      {earlier ? <MomentField id="it-at" label="It happened on" required value={when} onChange={(m) => { setWhen(m); setErr(""); }} invalid={!!err} errorId="it-err" /> : null}
      <ErrorText id="it-err" text={err} />
      <div><BusyButton className="btn btn-primary sm" onClick={add}><Icon name="plus" />Add note</BusyButton></div>
    </div></section>
  );
}

export function TimelineTab({ x, run }: { x: IncidentView; run: Run }) {
  const L = useLayer(); const [older, setOlder] = useState<{ events: EventView[]; next: number | null } | null>(null);
  const seen = new Map([...(older?.events ?? []), ...x.events].map((e) => [e.n, e])); const events = [...seen.values()].sort((a, b) => b.n - a.n); const next = older ? older.next : x.eventsNext;
  const more = () => attempt(L, async () => { const a = await openIncident(x.id, next); if (a?.kind === "record") setOlder({ events: [...events, ...a.events], next: a.eventsNext }); });
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 900 }}>
      <AddNote x={x} run={run} />
      <section className="card"><div className="c-head"><h2>Timeline</h2><span className="sub">Newest first</span></div><div className="c-body">
        {events.length ? <ol className="tl" aria-label="Timeline, newest first">{events.map((e) => (
          <li key={e.id} className="tl-i"><span className="tl-dot" aria-hidden="true" />
            <div style={{ minWidth: 0 }}><div className="tl-t">{e.label}</div><p className="inc-text">{e.text}</p>
              <div className="tl-m"><span>{e.by}</span><span aria-hidden="true">·</span><When at={e.at} />{e.occurredAt !== null ? <><span aria-hidden="true">·</span><span>Happened <When at={e.occurredAt} /></span></> : null}</div></div></li>))}</ol>
          : <Empty compact icon="clock" title="Nothing recorded yet" />}
        {next !== null ? <div style={{ marginTop: 12 }}><BusyButton className="btn btn-secondary sm" onClick={more}>Show older entries</BusyButton></div> : null}
      </div></section>
    </div>
  );
}
