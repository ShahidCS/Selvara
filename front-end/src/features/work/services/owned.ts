/* GAP-028/GAP-045 (Low batch 4b): the owner path from My Work, one function per change for OwnedDialogs.tsx. Production: the change on the
   server (server/ws/owned.ts), which checks that the signed-in person owns the record and that their role cannot open its module; the workspace
   (and My Work's list) reloads after each one. The demonstration (owner decision 2026-12-06, option A): the same change with the same rules on
   the in-browser demo data (ownedDemo.ts). */
import { API_ON } from "@/lib/rbac";
import { wsPost } from "@/services/ws";
import { addActionNoteDemo, addIssueNoteDemo, describeAiSystemDemo, markActionDoneDemo, proposeIssueClosureDemo, triageAiSignalDemo, withdrawIssueClosureDemo } from "./ownedDemo";

const seg = (v: string | number) => encodeURIComponent(String(v));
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
export const describeAiSystem = (id: string, f: { name: string; purpose: string; basis: string }) =>
  API_ON ? wsPost(`/ws/work/owned/ai/${seg(id)}`, f) : demo(() => describeAiSystemDemo(id, f));
export const triageAiSignal = (id: string, sid: string, action: "risk" | "issue" | "dismiss", reason?: string) =>
  API_ON ? wsPost<{ ref: string }>(`/ws/work/owned/ai/${seg(id)}/signals/${seg(sid)}/${action}`, action === "dismiss" ? { reason } : {})
    : demo(() => triageAiSignalDemo(id, sid, action, reason));
