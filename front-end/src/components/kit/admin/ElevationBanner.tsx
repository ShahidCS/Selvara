import { Icon } from "@/components/ui";
import { fmtCountdown, fmtUtc, useElevation } from "@/lib/elevation";
import { useLayer } from "@/hooks/useLayer";

/** Board header + banner copy. The countdown is derived from the stored expiry timestamp; the state is a display, not a control. */
export function ElevationBanner() {
  const L = useLayer(); const el = useElevation();
  const mins = Math.max(1, Math.ceil(el.remainingMs / 60000));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="banner info"><b>Sample data.</b> Customer names are fictional. Super admins have the admin space only: they manage tenants and billing and have no workspace access. No Selvara staff role reads workspace records. The support grants below are sample rows that open nothing in this demo. In the server build, a support session on a company&rsquo;s live grant reads that company&rsquo;s members, sign-in setting and audit log only, read-only and time-limited.</div>
      {el.active ? (
        <div className="banner warn" role="status" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <Icon name="shieldcheck" />
          <div style={{ flex: "1 1 280px" }}>
            <b>Elevated session</b> (ticket {el.ticket}): Hardware key · allow-listed network · just-in-time role expires in {mins} min.
            <div style={{ fontSize: "var(--type-caption-size)" }}>Until {fmtUtc(el.until as number)} · <span className="num" aria-hidden="true">{fmtCountdown(el.remainingMs)}</span> left · hardware key and network checks are simulated in this demo.</div>
          </div>
          {el.canElevate ? <button className="btn btn-secondary" onClick={() => { if (el.end()) L.toast("Elevation ended"); }}><Icon name="x" />End elevation</button> : null}
        </div>
      ) : (
        <div className="banner info" role="status">
          <b>Not elevated.</b> {el.canElevate ? "This session is non-privileged. Request just-in-time elevation (60 minutes maximum, reason of at least 15 characters and a ticket reference recorded) before making any change in the admin console." : "Elevation is available to platform super admins only. Your role has read-only access to this page."}
          {el.last ? <div style={{ fontSize: "var(--type-caption-size)" }}>{el.last.kind === "expired" ? "Elevation expired" : "Elevation ended"} at {fmtUtc(el.last.at)}: {el.last.note}.</div> : null}
        </div>
      )}
    </div>
  );
}
