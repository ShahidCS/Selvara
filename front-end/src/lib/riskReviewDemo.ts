/* The demonstration's "Record review" (lib/riskReview.ts holds the rule; server/ws/risk.ts reviewedIn is production's), for the register and for
   My Work. `via`: said in the log when an owner whose role does not open the register recorded it. */
import { wsLog } from "./audit";
import { riskLog, todayIso } from "./risk";
import { RISK_REVIEW_NOTE_MAX, RISK_REVIEW_OWNER_ONLY, riskReviewBlock, riskReviewNoteBlock, riskReviewedLine } from "./riskReview";
import { clampText } from "./security";
import { bumpData } from "./store";
import { SodError, isMe } from "./sod";

/* eslint-disable @typescript-eslint/no-explicit-any */
export function recordReviewDemo(r: any, noteIn: string, via = ""): { ok: boolean; msg?: string; reviewed?: string } {
  if (!r) return { ok: false, msg: "Risk not found" };
  if (!isMe(r.owner)) throw new SodError(RISK_REVIEW_OWNER_ONLY);
  const why = riskReviewBlock(r); if (why) return { ok: false, msg: why };
  const note = clampText(noteIn, RISK_REVIEW_NOTE_MAX); const bad = riskReviewNoteBlock(note); if (bad) return { ok: false, msg: bad };
  r.reviewed = todayIso(); riskLog(r, riskReviewedLine(note));
  wsLog("risk.reviewed", `${r.id}: ${note}${via ? `; ${via}` : ""}`, "Risk"); bumpData();
  return { ok: true, reviewed: r.reviewed };
}
