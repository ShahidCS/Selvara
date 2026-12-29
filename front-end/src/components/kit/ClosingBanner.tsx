/* GAP-077 follow-up: while a company is closing (its closure's 30-day export window), its admins and owners can still sign in, to read and
   export its data; an admin can also place a legal hold (BP-010) and decide a colleague's flagged export, and the server refuses every other
   change. This banner tells them so, with the end of the window the server's session carries. Display only: the server is the control. Status is never colour alone: an icon and the word "Closing". */
import { Chip } from "@/components/ui";
import { utcWhen } from "@/lib/format";
import { useApp } from "@/lib/store";

/** The roles a closing company's session can have (closing_company_access, migration 0022). */
export const CLOSING_ROLES = ["admin", "owner"];
export const closingText = (exportUntil: number) => `This company is closing. You can read and export data until ${utcWhen(exportUntil)}.`;
/** Admins only: an owner cannot place a hold, nor decide a flagged export. */
export const CLOSING_HOLD_TEXT = "You can also place a legal hold in Team & Rules › Retention: it stops the deletion of the company until it is released. A colleague's flagged export can be allowed once or refused in Team & Rules › Export permissions.";

export function ClosingBanner({ exportUntil, role }: { exportUntil: number; role: string }) {
  if (!CLOSING_ROLES.includes(role) || !Number.isFinite(exportUntil) || exportUntil <= 0) return null;
  return (
    <div className="banner warn closing-banner" role="status">
      <Chip cls="warn" icon="clock">Closing</Chip>
      <span>{closingText(exportUntil)}{role === "admin" ? ` ${CLOSING_HOLD_TEXT}` : ""}</span>
    </div>
  );
}

/** Why a change is off now: the company is closing (the banner's own words), or null. */
export const useClosingWhy = (): string | null => { const until = useApp((s) => s.closing?.exportUntil); return until ? closingText(until) : null; };
/** Buttons and forms the server refuses while the company is closing (server/closure.ts closingMay): shown, off, with the reason. */
export function WhileClosing({ children }: { children: React.ReactNode }) {
  const why = useClosingWhy();
  return why ? <fieldset disabled aria-label={why} title={why} style={{ display: "contents" }}>{children}</fieldset> : <>{children}</>;
}
