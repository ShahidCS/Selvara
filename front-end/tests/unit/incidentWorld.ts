import { expect } from "vitest";
import { world, body, error, type Who } from "./identityHarness";
import type { IncidentView, OpAnswer, IncidentReceipt } from "@/lib/incidentApi";

/* A company with every role, for the tests of the incidents on the server (server/ws/incidents.ts). Synthetic people and companies only. */
export type Name = "ada" | "ben" | "rosa" | "omar" | "ana" | "eve" | "finn" | "bill" | "aud" | "ven" | "vis" | "cara";
const PEOPLE: [Name, string, string][] = [["ada", "Ada Admin", "admin"], ["ben", "Ben Admin", "admin"], ["rosa", "Rosa Owner", "owner"], ["omar", "Omar Owner", "owner"], ["ana", "Ana Analyst", "analyst"], ["eve", "Eve Member", "employee"], ["finn", "Finn Member", "employee"],
  ["bill", "Bill Billing", "billing"], ["aud", "Aud Itor", "auditor"], ["ven", "Ven Dor", "vendor"], ["vis", "Vis Itor", "viewer"]];
export const SECRET = "Payroll laptop stolen";
export async function incidentWorld(only?: readonly Name[]) {
  const x = world(); const who = {} as Record<Name, Who>;
  for (const [k, name, role] of PEOPLE) if (!only || only.includes(k)) who[k] = await x.member(`${k}@north.example`, name, [x.NORTH, role]);
  who.cara = await x.member("cara@contoso.example", "Cara Admin", [x.CONTOSO, "admin"]);
  const post = (by: Name, path: string, b: Record<string, unknown> = {}) => x.call("POST", path, b, who[by].cookie);
  const get = (by: Name, path: string) => x.call("GET", path, {}, who[by].cookie);
  const report = async (by: Name = "eve", over: Record<string, unknown> = {}): Promise<string> => {
    const r = await post(by, "ws/incident-reports", { title: SECRET, description: "A synthetic laptop was taken from a desk.", noticedAt: x.w.clock - 1000, personalData: "unknown", restricted: false, ...over }); expect(error(r)).toBe(""); return body<{ id: string }>(r).id; };
  const op = (by: Name, id: string, name: string, b: Record<string, unknown> = {}) => post(by, `ws/incidents/${id}/${name}`, b);
  /** One that must work. */
  const did = async (by: Name, id: string, name: string, b: Record<string, unknown> = {}) => { const r = await op(by, id, name, b); expect(`${name}: ${r.status} ${error(r)}`).toBe(`${name}: 200 `); return body<OpAnswer & Record<string, string>>(r); };
  const view = async (by: Name, id: string, q = "") => { const r = await get(by, `ws/incidents/${id}${q}`); expect(error(r)).toBe(""); return body<IncidentView>(r); };
  const receipt = async (by: Name, id: string) => body<IncidentReceipt>(await get(by, `ws/incidents/${id}`));
  const decide = (by: Name, requestId: string, decision: "approve" | "reject" | "withdraw", reason = "Checked and agreed by me") => post(by, `ws/four-eyes/${requestId}/${decision}`, { reason });
  const duty = (by: Name, ...duties: string[]) => { x.dir.memberships.find((m) => m.userId === who[by].id && m.tenantId === x.NORTH)!.duties = duties; };
  const leave = (by: Name, status: "Suspended" | "Active" = "Suspended") => { x.dir.memberships.find((m) => m.userId === who[by].id)!.status = status; };
  /** Time passes; sessions end with it, so everybody signs in again. */
  const later = async (ms: number) => { x.w.clock += ms; for (const k of Object.values(who)) if (x.dir.memberships.find((m) => m.userId === k.id)?.status === "Active") k.cookie = await x.signIn(k.email); };
  const setting = (v: "duty" | "admin" | "two") => x.setting(x.NORTH, "incident.breachDecider", v);
  const regulated = () => { x.dir.govPlatform.set(x.NORTH, { tier: "regulated", locks: {} }); };
  /** An incident being investigated, led by `lead`. */
  const investigated = async (lead: Name = "rosa", over: Record<string, unknown> = {}) => {
    const id = await report("eve", over); await did("ada", id, "move", { to: "Triage" }); await did("ada", id, "details", { severity: "Low", type: "Other" }); await did("ada", id, "lead", { memberId: who[lead].id }); await did("ada", id, "move", { to: "Investigating" }); return id; };
  const BREACH = { breach: true, authority: true, people: false, customers: false }, NONE = { breach: false, authority: false, people: false, customers: false };
  const reasons = "The synthetic data on it was not encrypted.";
  /** One that is ready to be closed: reviewed, decided as no breach. */
  const reviewed = async (lead: Name = "rosa", decider: Name = "ben", over: Record<string, unknown> = {}) => {
    const id = await investigated(lead, over); await did("ada", id, "move", { to: "Contained", note: "It was locked from afar." }); await did("ada", id, "move", { to: "Recovered", note: "A new laptop was issued." }); await did("ada", id, "move", { to: "In review" });
    if ((await view("ada", id)).breach.missing) await did(decider, id, "decide", { outcome: NONE, reasons });
    await did("ada", id, "review", { impact: "Nobody was harmed at all.", rootCause: "The desk was not locked.", lessons: "Lock the desks at night.", noActionsWhy: "The desks are locked now." }); return id; };
  const audit = () => x.store.auditLog.map((e) => `${e.action} ${e.target}`).join("\n");
  return { ...x, who, post, get, report, op, did, view, receipt, decide, duty, leave, later, setting, regulated, investigated, reviewed, BREACH, NONE, reasons, audit, tell: (by: Name, re: RegExp) => x.told(who[by].id, re) };
}
export type IncidentWorld = Awaited<ReturnType<typeof incidentWorld>>;
export { body, error };
