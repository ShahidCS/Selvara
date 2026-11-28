import Link from "next/link";
import { Icon } from "@/components/ui";
import { ELEVATE_TEXT, useElevation } from "@/lib/elevation";
import { useGo } from "@/lib/route";

/** What a locked control says to a role that can never elevate (support): a plain note instead of an "Elevate" prompt it cannot use (UI review v0.4 A7, E2-7). */
export const READ_ONLY_TEXT = "Read-only for your role";

/** Disable state for admin mutation controls. `title` is the exact text "Elevate to make changes" for a role that may elevate, and "Read-only for your
 *  role" for one that never can (canElevate in lib/elevation.ts: support never elevates). Display only: services refuse without an elevation too. */
export function useGate(): { locked: boolean; title: string | undefined; canElevate: boolean } {
  const el = useElevation();
  return { locked: !el.active, title: el.active ? undefined : el.canElevate ? ELEVATE_TEXT : READ_ONLY_TEXT, canElevate: el.canElevate };
}

/** Banner shown on admin pages while the session is not elevated: browsing stays read-only and links to the Elevated Access page. While elevated
 *  it hides itself: the top bar shows the elevated session (ElevationChip) on every admin page. */
export function ElevateGateBanner() {
  const el = useElevation(); const go = useGo();
  if (el.active) return null;
  return (
    <div className="banner info" role="status" style={{ flex: "0 0 auto", marginBottom: 12, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <Icon name="shieldcheck" />
      <span style={{ flex: "1 1 260px" }}><b>Read-only.</b> {el.canElevate ? "Changes need an active elevated session (reason and ticket recorded)." : "Your role cannot make changes here. Ask a platform super admin."}</span>
      {el.canElevate ? <Link href="/admin/elevation" className="btn btn-secondary sm" onClick={(e) => { e.preventDefault(); go("/admin/elevation"); }}>{ELEVATE_TEXT}</Link> : null}
    </div>
  );
}
