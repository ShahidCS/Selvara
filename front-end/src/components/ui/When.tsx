/* Server times on screen (phase 2, WS7). Times are stored and sent in UTC and shown in the reader's zone (lib/timeZone.ts: their own choice,
   else the company's default, else the browser's), always with the zone's name: "1 Dec 2026, 14:09 PKT". A calendar day (a due date, an
   effective date, or an older record that kept only the day) is shown as a date and never given a time it does not have. The machine value
   is in <time datetime>; the same instant in UTC is in the tooltip. */
import { useEffect, useState } from "react";
import { formatClock, formatDay, formatInstant, formatInstantDay, parseWhen, relTime } from "@/lib/format";
import { useZone } from "@/lib/timeZone";
import type { RecordStamps as Stamps } from "@/lib/activity";

/** A time in full ("1 Dec 2026, 14:09 PKT"), a day as a date ("1 Dec 2026"); `dateOnly` shows only the day of an instant, `stack` puts the time
 *  of day on a second line (narrow table columns). Nothing for no value. */
export function When({ at, dateOnly, stack, empty = null }: { at: unknown; dateOnly?: boolean; stack?: boolean; empty?: React.ReactNode }) {
  const tz = useZone(); const w = parseWhen(at);
  if (!w) return <>{empty}</>;
  if (w.kind === "text") return <>{w.text}</>;
  if (w.kind === "day") return <time dateTime={w.day}>{formatDay(w.day)}</time>;
  const iso = new Date(w.ms).toISOString();
  if (stack && !dateOnly) return <time dateTime={iso} title={formatInstant(w.ms, "UTC")}>{formatInstantDay(w.ms, tz)}<br />{formatClock(w.ms, tz)}</time>;
  return <time dateTime={iso} title={formatInstant(w.ms, "UTC")}>{dateOnly ? formatInstantDay(w.ms, tz) : formatInstant(w.ms, tz)}</time>;
}

/** The current time, moving on every minute (relative times stay right while a page is open). */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);
  return now;
}
/** For lists: "2h ago", with the full time in the tooltip and, for screen readers, in place of the short form. A day stays a date. */
export function RelTime({ at, empty = null }: { at: unknown; empty?: React.ReactNode }) {
  const tz = useZone(); const now = useNow(); const w = parseWhen(at);
  if (!w) return <>{empty}</>;
  if (w.kind !== "instant") return <When at={at} />;
  const full = formatInstant(w.ms, tz);
  return <time dateTime={new Date(w.ms).toISOString()} title={full}><span aria-hidden="true">{relTime(w.ms, now, tz)}</span><span className="vh">{full}</span></time>;
}

/** A record page's line: "Created by X · <time> · Last modified by Y · <time>". The names and times come from the server's stamps. */
export function RecordStamps({ stamps }: { stamps: Stamps | null | undefined }) {
  if (!stamps || (!stamps.createdAt && !stamps.updatedAt)) return null;
  const by = (who: string | null | undefined) => (who ? <> by <b>{who}</b></> : null);
  const changed = !!stamps.updatedAt && (stamps.updatedAt !== stamps.createdAt || stamps.updatedBy !== stamps.createdBy);
  return (
    <p className="rec-stamps" data-testid="record-stamps">
      {stamps.createdAt ? <span>Created{by(stamps.createdBy)} · <When at={stamps.createdAt} /></span> : null}
      {stamps.createdAt && changed ? <span aria-hidden="true"> · </span> : null}
      {changed || !stamps.createdAt ? <span>Last modified{by(stamps.updatedBy)} · <When at={stamps.updatedAt} /></span> : null}
    </p>
  );
}
