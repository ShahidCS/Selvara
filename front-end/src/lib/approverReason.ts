/* The demonstration: approving and rejecting through the engine (lib/approvals.ts), then the decision's reason in the log, after the engine's
   own entry, and the person who asked told. Every module decides through these two. Production writes one entry with both. */
import { adminLog } from "./adminAudit";
import { approve as engineApprove, reject as engineReject, type Approval } from "./approvals";
import { wsLog } from "./audit";
import { approvalRecordedText } from "./requestReason";
import { tellDecided } from "./demoTell";
import { BREACH_KIND, CLOSE_KIND } from "./incidentKinds";

/** The kinds whose reason stays with their record (server/ws/foureyes.ts `quiet`): not in the log, and not in the notice to the person who asked. */
const QUIET = [CLOSE_KIND, BREACH_KIND];

function logged(a: Approval, reason: string): Approval {
  const action = `approval.${a.kind}.reason`; const text = approvalRecordedText(a, String(reason || "").trim().slice(0, 300));
  if (QUIET.includes(a.kind)) { /* the reason is on the incident's own timeline, never in the log everybody reads (lib/incidentTexts.ts) */ } else if (a.domain === "admin") adminLog(action, text, { categories: ["Approval"], basis: "Legitimate interest" }); else wsLog(action, text, "Approval");
  tellDecided(a, QUIET.includes(a.kind) ? "" : String(reason || "").trim().slice(0, 300));
  return a;
}
export const approve = (id: string, reason: string): Approval => logged(engineApprove(id, reason), reason);
export const reject = (id: string, reason: string): Approval => logged(engineReject(id, reason), reason);
