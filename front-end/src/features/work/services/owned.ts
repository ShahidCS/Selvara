/* GAP-028/GAP-045 (Low batch 4b): the owner path from My Work, one function per change for OwnedDialogs.tsx. Production: the change on the
   server (server/ws/owned.ts), which checks that the signed-in person owns the record and that their role cannot open its module; the workspace
   (and My Work's list) reloads after each one. The demonstration (owner decision 2026-12-06, option A): the same change with the same rules on
   the in-browser demo data (ownedDemo.ts). */
import type { AiDescription, OwnedRequest } from "@/lib/actionable";
import { API_ON } from "@/lib/rbac";
import { SERVER_ROUTES } from "@/services/sodApprovals";
import { loadWorkspace, wsPost } from "@/services/ws";
import { addActionNoteDemo, addIssueNoteDemo, describeAiSystemDemo, markActionDoneDemo, proposeIssueClosureDemo, triageAiSignalDemo, withdrawIssueClosureDemo } from "./ownedDemo";

const seg = (v: string | number) => encodeURIComponent(String(v));
/** The server refused the change: the records are read again, then the refusal is shown. */
const readAgain = async (e: unknown): Promise<never> => { const st = (e as { status?: number })?.status ?? 0; if (st >= 400 && st < 500) await loadWorkspace().catch(() => undefined); throw e; };
/** The demo change as a promise, so a refusal (SodError) reaches the dialog the same way as the server's. */
const demo = <T,>(fn: () => T): Promise<T> => new Promise<T>((done) => done(fn()));

export const addIssueNote = (id: string, text: string) =>
  API_ON ? wsPost(`/ws/work/owned/issues/${seg(id)}/notes`, { text }) : demo(() => addIssueNoteDemo(id, text));
export const proposeIssueClosure = (id: string, note: string) =>
  API_ON ? wsPost<{ approvalId: string }>(`/ws/work/owned/issues/${seg(id)}/closure`, { note }) : demo(() => proposeIssueClosureDemo(id, note));
export const withdrawIssueClosure = (id: string) =>
  API_ON ? wsPost(`/ws/work/owned/issues/${seg(id)}/closure/withdraw`) : demo(() => withdrawIssueClosureDemo(id));
export const addActionNote = (riskId: string, n: number, text: string) =>
  API_ON ? wsPost(`/ws/work/owned/actions/${seg(riskId)}/${seg(n)}/notes`, { text }) : demo(() => addActionNoteDemo(riskId, n, text));
export const markActionDone = (riskId: string, n: number) =>
  API_ON ? wsPost(`/ws/work/owned/actions/${seg(riskId)}/${seg(n)}/done`) : demo(() => markActionDoneDemo(riskId, n));
/** Only the fields the person changed, each with what it said when they started (`was`). When somebody changed one of them meanwhile the change
 *  is refused, and the records are read again so the person sees what the field says now. */
export const describeAiSystem = (id: string, f: AiDescription & { was?: AiDescription }): Promise<unknown> =>
  API_ON ? wsPost(`/ws/work/owned/ai/${seg(id)}`, f).catch(readAgain) : demo(() => describeAiSystemDemo(id, f));
export const triageAiSignal = (id: string, sid: string, action: "risk" | "issue" | "dismiss", reason?: string) =>
  API_ON ? wsPost<{ ref: string }>(`/ws/work/owned/ai/${seg(id)}/signals/${seg(sid)}/${action}`, action === "dismiss" ? { reason } : {})
    : demo(() => triageAiSignalDemo(id, sid, action, reason));

/** BP-003: a Compliance Lead's or a Risk Committee member's decision on a request listed in My Work, through that request's own route (which checks the duty, the request
 *  and the reason again). Production only: the demonstration has no duties. An emergency policy change is decided in the policy viewer. When it
 *  is refused (the record changed since My Work read it, or the request expired or was decided meanwhile), the list is read again so the person
 *  looks at it as it is now. */
export const decideRequest = (r: OwnedRequest, decision: "approve" | "reject", reason: string): Promise<unknown> =>
  sendDecision(r, decision, reason).catch(readAgain);
function sendDecision(r: OwnedRequest, decision: "approve" | "reject", reason: string): Promise<unknown> {
  const on = seg(r.subject);
  switch (r.kind) {
    case "issue.close": return wsPost(`/ws/issues/${on}/closure/decision`, { decision: decision === "approve" ? "verify" : "reject", note: reason });
    case "evidence.delete": return wsPost(`/ws/evidence/${on}/delete-requests/${decision}`, { reason, seen: r.seen });
    case "control.exception": return wsPost(`/ws/controls/${on}/exceptions/${seg(r.ref ?? "")}`, { decision, reason });
    case "risk.import": return wsPost(`/ws/risk-imports/${seg(r.id)}/${decision}`, { reason });
    case "risk.acceptance.second": case "risk.acceptance.committee": return wsPost(`/ws/risks/${on}/second-approval/decision`, { decision, reason });
    case "risk.board-evidence": return wsPost(`/ws/risks/${on}/board-evidence/decision`, { decision, reason });
    case "risk.owner-acceptance": return wsPost(`/ws/risks/${on}/concurrence/decision`, { decision, reason });
    default: return wsPost(`${SERVER_ROUTES[r.kind] ?? "/ws/four-eyes"}/${seg(r.id)}/${decision}`, { reason });
  }
}
