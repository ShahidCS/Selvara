/* GAP-072: the company's own RoPA register in production (server/ws/ropa.ts; rules: lib/ropaRegister.ts). Every change goes to the server,
 * which checks every rule again (company admins only, a different admin approves each version) and records it in the company's audit log;
 * after a change the workspace reloads, so the RoPA approvals and this register show the result. The demonstration build has no register of
 * its own: it shows the reference template (RopaRegister.tsx). */
import type { Approval } from "@/lib/approvals";
import type { RopaFields, RopaTemplate } from "@/lib/ropaRegister";
import { apiFetch } from "@/services/http";
import { wsPost } from "@/services/ws";

export interface RopaActivityView {
  id: string; template: string | null; status: "Draft" | "Approved" | "Retired";
  /** the version in force (0: never approved) */ ver: number; current: RopaFields | null; owner: string | null; ownerId: string | null;
  approvedAt: number | null; approvedBy: string | null; reviewDue: string | null; overdue: boolean;
  draft: { fields: RopaFields; owner: string; ownerId: string; editors: string[]; savedAt: number } | null;
  awaiting: { approvalId: string; kind: string; requestedBy: string; expiresAt: number } | null;
  retiredAt: number | null; retiredBy: string | null; createdBy: string;
}
export interface RopaRegisterView { activities: RopaActivityView[]; template: RopaTemplate[]; max: number; approvals: Approval[] }
export interface RopaVersionView { id: string; v: number; fields: RopaFields; owner: string; note: string; requestedBy: string; editors: string[]; approvedBy: string; approvedAt: number }

const at = (id: string, what = "") => `/ws/ropa/${encodeURIComponent(id)}${what ? `/${what}` : ""}`;
export const getRopa = () => apiFetch<RopaRegisterView>("/ws/ropa");
export const ropaVersions = (id: string) => apiFetch<{ id: string; versions: RopaVersionView[] }>(at(id, "versions")).then((b) => b.versions);
/** A new activity, as a draft: copied from a reference activity (`template`, with the role in `fields`) or blank (`fields`). */
export const createRopa = (b: { template: string; fields: Pick<RopaFields, "role" | "controllers" | "processing"> } | { fields: RopaFields; ownerId: string }) => wsPost<{ id: string }>("/ws/ropa", b);
export const saveRopaDraft = (id: string, fields: RopaFields, ownerId: string) => wsPost<{ id: string }>(at(id, "draft"), { fields, ownerId });
export const submitRopa = (id: string, note: string) => wsPost<{ id: string; approvalId: string }>(at(id, "submit"), { note });
export const discardRopaDraft = (id: string) => wsPost<{ id: string; removed: boolean }>(at(id, "discard"));
export const retireRopa = (id: string, reason: string) => wsPost<{ id: string; approvalId: string }>(at(id, "retire"), { reason });
