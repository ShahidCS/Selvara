/* Production (API mode) elevation state for the Admin Console screens: read from the server, which is the only control (the database checks it
   again for company changes). The page only disables buttons and explains; an expired elevation turns the page read-only at its expiry time. */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/ui";
import { useGo } from "@/lib/route";
import { useData } from "@/lib/store";
import { getElevation, type ServerElevation } from "@/services/platform";

export const ELEVATE_TEXT = "Elevate to make changes";
/** What a locked control says to support, which never elevates. */
export const SUPPORT_READ_ONLY = "Support accounts read only";
/** Why a change is locked now, or undefined while elevated. Display only: the server refuses without an elevation too. */
export const elevationLock = (s: Pick<ElevationState, "locked" | "canElevate">): string | undefined => (!s.locked ? undefined : s.canElevate ? ELEVATE_TEXT : SUPPORT_READ_ONLY);

/** GAP-086: how long until the screen asks the server again after the elevation ends (a second after its end time, so the server records the
 *  expiry while the tab is open); null when it ended already or is too far off for a browser timer. */
export const expiryReloadIn = (expiresAt: number, now: number): number | null => {
  const wait = expiresAt - now + 1_000; return wait < 0 || wait > 2_147_000_000 ? null : wait;
};

export interface ElevationState { el: ServerElevation | null; canElevate: boolean; loaded: boolean; locked: boolean; reload: () => void; /** phase 4a: elevated in another session */ elsewhere?: boolean }
export function useServerElevation(): ElevationState {
  const v = useData();
  const [st, setSt] = useState<{ el: ServerElevation | null; canElevate: boolean; loaded: boolean; elsewhere?: boolean }>({ el: null, canElevate: false, loaded: false });
  const [now, setNow] = useState(() => Date.now());
  const reload = useCallback(() => { getElevation().then((r) => setSt({ el: r.elevation, canElevate: r.canElevate, loaded: true, elsewhere: !!r.elsewhere }), () => setSt({ el: null, canElevate: false, loaded: true })); }, []);
  useEffect(() => { reload(); }, [v, reload]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(t); }, []);
  // GAP-086: ask the server again just after the elevation's end time, so it records the expiry while the tab is open.
  const ends = st.el?.expiresAt;
  useEffect(() => {
    const wait = ends === undefined ? null : expiryReloadIn(ends, Date.now()); if (wait === null) return;
    const t = setTimeout(() => { setNow(Date.now()); reload(); }, wait);
    return () => clearTimeout(t);
  }, [ends, reload]);
  const live = !!st.el && st.el.expiresAt > now;
  return { el: live ? st.el : null, canElevate: st.canElevate, loaded: st.loaded, locked: !live, reload, elsewhere: !live && !!st.elsewhere };
}

/** Read-only notice while not elevated. `support`: what a support account does on this page, where it is more than reading. */
export function ServerElevationBanner({ s, support }: { s: ElevationState; support?: string }) {
  const go = useGo();
  if (!s.loaded) return null;
  // while elevated, the top bar's chip shows the session (ticket, time left, End), as in the demonstration build (A7), so no banner here
  if (s.el) return null;
  return (
    <div className="banner info" role="status" style={{ flex: "0 0 auto", marginBottom: 12, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <Icon name="shieldcheck" />
      <span style={{ flex: "1 1 260px" }}>{s.canElevate || !support ? <><b>Read-only.</b> </> : null}{s.elsewhere ? "You are elevated in another session (another tab, browser or device). An elevation works only in the session that started it: make the change there, or end it under Elevated Access and elevate here. " : ""}{s.canElevate ? "Changes need an elevated session (reason and ticket recorded, 60 minutes at most)." : support ?? "Support accounts browse only; changes are made by elevated platform super admins."}</span>
      {s.canElevate ? <Link href="/admin/elevation" className="btn btn-secondary sm" onClick={(e) => { e.preventDefault(); go("/admin/elevation"); }}>{ELEVATE_TEXT}</Link> : null}
    </div>
  );
}
