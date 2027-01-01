/* A review of a risk that changes nothing (owner decision 2026-12-29). The risk's owner alone records it, with a note: the day it was last
   reviewed moves, and the scores, the approval and the last editor stay. A risk that is closed, whose acceptance ran out, or whose acceptance
   waits for a decision keeps its own rules. Shared by the server (server/ws/risk.ts, owned.ts, scheduler.ts, insight.ts) and the demonstration. */
import { settingOf, type SettingValue } from "./governance";
import { RISK_EXPIRED, RISK_EXPIRED_SUBMIT, addMonthsIso, riskAcceptPendingBlock, riskClosedBlock, textBlock } from "./rulesWs";

export const RISK_REVIEW_NOTE_MIN = 10;
export const RISK_REVIEW_NOTE_MAX = 500;
export const RISK_REVIEW_OWNER_ONLY = "Only the risk's owner records its review. Ask them to, or change the risk's owner first.";
type Reviewed = { status: string; pendingAcceptance?: unknown };
/** Why no review can be recorded on this risk now, or null. */
export const riskReviewBlock = (r: Reviewed): string | null =>
  riskClosedBlock(r.status) || (r.status === RISK_EXPIRED ? RISK_EXPIRED_SUBMIT : null) || riskAcceptPendingBlock(r);
/** Why this note is not enough, or null. */
export const riskReviewNoteBlock = (note: string): string | null => textBlock(note, RISK_REVIEW_NOTE_MIN, "A note on what you checked");
/** The risk's own history line. */
export const riskReviewedLine = (note: string): string => `Reviewed without a change: ${note}`;
const MONTHS: Record<string, string> = { Extreme: "risk.reviewMonthsHigh", High: "risk.reviewMonthsHigh", Medium: "risk.reviewMonthsMedium", Low: "risk.reviewMonthsLow" };
/** The dialog that asks for it, in the register and in My Work. */
export const RISK_REVIEW_ASK = { title: "Record review", label: "What you checked", confirm: "Record review", min: RISK_REVIEW_NOTE_MIN, max: RISK_REVIEW_NOTE_MAX };
/** The day a risk's next review is due, by the rating band of its current score and the company's cadence; null when nobody recorded a day. */
export function riskReviewDue(reviewed: unknown, band: string, settings: Record<string, SettingValue>): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(reviewed ?? "")) ? addMonthsIso(String(reviewed), settingOf<number>(settings, MONTHS[band] ?? MONTHS.Low)) : null;
}
/** Whether a risk's review is due on this day: an open one only, as an accepted risk is looked at again when its acceptance ends. */
export const riskReviewIsDue = (r: { status: string }, due: string | null, today: string): boolean => (r.status === "Open" || r.status === "In review") && !!due && due <= today;

/** The owner of an accepted risk and whoever recorded the acceptance, when it ended before its date. */
export const acceptanceEndedText = (r: { id: string; title: string }, why: string): string =>
  `The acceptance of risk ${r.id} ${r.title.slice(0, 80)} was withdrawn: ${why.slice(0, 200)}. The risk is open again: treat it, or accept it again.`;
/** The same, for the risks one import changed. */
export const acceptancesEndedText = (ids: readonly string[]): string =>
  `An import withdrew the acceptances of ${ids.length} risks: ${ids.slice(0, 3).join(", ")}${ids.length > 3 ? ` and ${ids.length - 3} more` : ""}. They are open again: treat them, or accept them again.`;
