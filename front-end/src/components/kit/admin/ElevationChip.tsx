/* The elevated session in the Admin Console top bar (UI review v0.4 A7, finding E2-1): label, ticket, time left and End, on every admin page
   while the session is elevated (the read-only banner hides itself then). The time left comes from the stored expiry and re-renders at most once a
   second (useElevation). The timer is not a live region (aria-live off), so a screen reader is not told every tick; the toast (role=status) says
   the start (on the Elevated Access page), the five-minute warning and the end (End here, or expiry). The warning changes nothing on the page:
   no navigation, and an open drawer or dialog stays open with what was typed.
   Display only: lib/elevation.ts holds the state and ends it (audited); every service refuses a change without a live elevation. */
import { useEffect, useRef } from "react";
import { Icon } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { fmtCountdown, fmtUtc, useElevation } from "@/lib/elevation";

/** The warning comes this long before the elevation ends. */
export const ELEV_WARN_MS = 5 * 60_000;
/** The expiry of the elevation already warned about. Module state, so a remounted top bar does not warn twice. */
let warnedFor = 0;
const hhmm = (ms: number) => fmtUtc(ms).slice(11); // "14:38 UTC"

/** The warning, said once, when an elevated session is in its last five minutes; null otherwise. */
export function elevationWarning(until: number | null, remainingMs: number): string | null {
  if (!until || remainingMs <= 0 || remainingMs > ELEV_WARN_MS) return null;
  const m = Math.max(1, Math.ceil(remainingMs / 60_000));
  return `Your elevated session ends in ${m} minute${m === 1 ? "" : "s"}, at ${hhmm(until)}. Finish your change now: open forms stay open.`;
}

export function ElevationChip() {
  const el = useElevation(); const L = useLayer();
  const until = el.active ? el.until : null;
  const warning = elevationWarning(until, el.remainingMs);

  useEffect(() => {
    if (!warning || !until || warnedFor === until) return;
    warnedFor = until;
    L.toast(warning, "info", { ms: 12_000 });
  }, [warning, until, L]);

  // the end by expiry is said once; End says so itself below, and the Elevated Access page says so for its own End button
  const last = useRef(el.last);
  useEffect(() => {
    if (el.last && el.last !== last.current && el.last.kind === "expired") L.toast("Your elevated session has expired. Admin pages are read-only again; open forms keep what you entered.", "info", { ms: 10_000 });
    last.current = el.last;
  }, [el.last, L]);

  if (!until) return null;
  const end = () => { if (el.end()) L.toast("Elevation ended"); };
  return (
    <div className="elev-chip" role="group" aria-label="Elevated session" data-warn={warning ? "" : undefined} title={`Elevated until ${fmtUtc(until)}, ticket ${el.ticket}`}>
      <Icon name={warning ? "alert" : "shieldcheck"} />
      <span className="elev-chip-l">{warning ? "Ending soon" : "Elevated"}</span>
      <span className="elev-chip-tk num">{el.ticket}</span>
      <span className="elev-chip-time num" role="timer" aria-live="off">{fmtCountdown(el.remainingMs)}<span className="vh"> left, until {hhmm(until)}</span></span>
      <button type="button" className="btn btn-secondary sm" aria-label="End elevation" onClick={end}>End</button>
    </div>
  );
}
