/* GAP-028/GAP-045 (Low batch 4b): the owner path from My Work, production only. Each call is a change on the server (server/ws/owned.ts),
   which checks that the signed-in person owns the record and that their role cannot open its module; the workspace (and My Work's list)
   reloads after each one. */
import { wsPost } from "@/services/ws";

const seg = (v: string | number) => encodeURIComponent(String(v));
export const addIssueNote = (id: string, text: string) => wsPost(`/ws/work/owned/issues/${seg(id)}/notes`, { text });
export const proposeIssueClosure = (id: string, note: string) => wsPost<{ approvalId: string }>(`/ws/work/owned/issues/${seg(id)}/closure`, { note });
export const withdrawIssueClosure = (id: string) => wsPost(`/ws/work/owned/issues/${seg(id)}/closure/withdraw`);
export const addActionNote = (riskId: string, n: number, text: string) => wsPost(`/ws/work/owned/actions/${seg(riskId)}/${seg(n)}/notes`, { text });
export const markActionDone = (riskId: string, n: number) => wsPost(`/ws/work/owned/actions/${seg(riskId)}/${seg(n)}/done`);
export const describeAiSystem = (id: string, f: { name: string; purpose: string; basis: string }) => wsPost(`/ws/work/owned/ai/${seg(id)}`, f);
export const triageAiSignal = (id: string, sid: string, action: "risk" | "issue" | "dismiss", reason?: string) =>
  wsPost<{ ref: string }>(`/ws/work/owned/ai/${seg(id)}/signals/${seg(sid)}/${action}`, action === "dismiss" ? { reason } : {});
