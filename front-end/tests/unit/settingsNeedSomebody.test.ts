import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { body, error, world, type Who, type World } from "./identityHarness";
import { NO_AGENT_DECIDER, NO_AI_DECIDER, NO_OTHER_ADMIN, NO_OTHER_ADMIN_OR_OWNER } from "@/lib/requestPath";
import { POLICY_WINDOW_MAX_H, POLICY_WINDOW_NO_SECOND, fewApproversText } from "@/lib/rulesWs";
import { NEED_SECOND_ADMIN_SETTING } from "@/lib/rules";
import { DATA } from "@/lib/data";
import { ROLES } from "@/lib/rbac";
import { appStore } from "@/lib/store";
import { approvals } from "@/lib/approvals";
import { addWebhook, createKey } from "@/features/api/services/api";
import { ASST, createAgent, toggleMcp } from "@/features/assistant/services/assistant";
import { requestTrustedNet } from "@/services/team";
import { setPolicyWindow } from "@/services/policyWindow";
import { setExportRoles } from "@/services/exports";

/* A request to change the workspace's configuration that nobody could approve is refused when it is made, saying who is missing and what to do;
   nothing is stored and nothing waits (owner decision of 2026-12-30; SOD_MATRIX section 1, rule 9). Where Selvara staff may decide in place of a
   missing second admin it is accepted and goes to them. Through `handle`, as /api runs it. Synthetic people and companies only. */
let x: World; let jordan: Who;
const post = (w: Who, path: string, b: Record<string, unknown> = {}) => x.call("POST", path, b, w.cookie);
const m = (e: string, n: string, role: string) => x.member(`${e}@northwind.example`, n, [x.NORTH, role]);
const requests = () => (x.d.ws as unknown as { st: { requests: { kind: string; status: string }[] } }).st.requests;
const seed = () => x.d.ws.tx(x.system(x.NORTH), x.w.clock, async (t) => {
  const agent = (id: string, runsAs: string, autonomy: string, createdById: string) => ({ id, name: `Agent ${id}`, trigger: "Risk updated", runsAs, autonomy, status: "Paused", createdBy: "Somebody", createdById, createdAt: t.now, certifiedUntil: t.now + 86400_000 * 30 });
  await t.insert("agent", "AG-91", agent("AG-91", "Read-only", "Suggests only", jordan.id)); await t.insert("agent", "AG-92", agent("AG-92", "Service account", "Acts (logged)", jordan.id));
  await t.insert("ai-settings", "company", { enabled: false, mode: "block", trackRecord: 0, changes: [] });
  await t.insert("ai-system", "AI-01", { id: "AI-01", name: "Reply drafter", status: "In review", owner: "Jordan Avery", ownerId: jordan.id, guardrail: "Standard", euClass: "Limited", euState: { state: "Confirmed" }, signals: [], oversight: [] });
  await t.insert("scim-group", "g-1", { id: "g-1", displayName: "GRC admins", members: [] });
  await t.insert("integration", "INT-1", { id: "INT-1", provider: "okta", label: "Okta", status: "Setting up", config: {}, createdBy: "Jordan Avery", createdById: jordan.id, createdAt: t.now, health: "Never synced", counts: {}, tests: [], nonce: "n" });
});
beforeEach(async () => {
  x = world(); jordan = await m("jordan", "Jordan Avery", "admin"); x.d.ai = {} as never;
  const own = x.dir.memberships.find((y) => y.userId === jordan.id)!; (own as { designation?: string }).designation = "owner";
  await x.sso(x.NORTH, ["northwind.example"], [{ id: jordan.id, name: "Jordan Avery" }]); await seed();
});
type Ask = [name: string, path: string, body: Record<string, unknown>, says: string, roles: "admin" | "both"];
const ASKS: Ask[] = [
  ["an API key that writes", "ws/api-keys", { label: "Writer", scope: "Read/Write", days: 30 }, NO_OTHER_ADMIN, "admin"],
  ["a webhook", "ws/webhooks", { url: "https://hooks.example.com/grc", events: ["issue.created"] }, NO_OTHER_ADMIN, "admin"],
  ["a SCIM token", "ws/scim-tokens", { label: "Identity provider", days: 90, ips: [] }, NO_OTHER_ADMIN, "admin"],
  ["a SCIM group mapping", "ws/scim-groups/g-1/mapping", { role: "analyst" }, NO_OTHER_ADMIN, "admin"],
  ["an integration", "ws/integrations/INT-1/connect", { fields: { domain: "northwind.okta.com", clientId: "0oa1b2c3d4e5f6g7h8" } }, NO_OTHER_ADMIN, "admin"],
  ["AI for the company", "ws/assistant/ai", { on: true }, NO_OTHER_ADMIN, "admin"],
  ["masking personal data", "ws/assistant/pii-mode", { mode: "mask" }, NO_OTHER_ADMIN, "admin"],
  ["a new agent", "ws/assistant/agents", { name: "Nudger", trigger: "Risk updated", runsAs: "Read-only" }, NO_OTHER_ADMIN_OR_OWNER, "both"],
  ["enabling an agent", "ws/assistant/agents/AG-91/toggle", {}, NO_AGENT_DECIDER, "both"],
  ["raising an agent", "ws/assistant/agents/AG-91/autonomy/raise", { reason: "It has a clean record" }, NO_AGENT_DECIDER, "both"],
  ["an MCP grant", "ws/assistant/mcp/workspace-read/toggle", {}, NO_OTHER_ADMIN_OR_OWNER, "both"],
  ["archiving an AI system", "ws/ai/systems/AI-01/archive", {}, NO_AI_DECIDER, "both"],
  ["an AI guardrail", "ws/ai/systems/AI-01/guardrail", { guardrail: "Restricted" }, NO_AI_DECIDER, "both"],
];

describe("a configuration change that nobody could approve", () => {
  it.each(ASKS)("%s is refused when it is asked for, and nothing waits", async (_n, path, b, says) => {
    const before = [requests().length, x.store.auditLog.filter((e) => /requested|created/.test(e.action)).length]; const r = await post(jordan, path, b);
    expect([r.status, error(r)]).toEqual([400, says]); expect(says).toMatch(/Team & Rules/);
    expect([requests().length, x.store.auditLog.filter((e) => /requested|created/.test(e.action)).length]).toEqual(before);
  });
  it.each(ASKS.filter(([n]) => n !== "an integration"))("%s is accepted once somebody could approve it", async (_n, path, b, _s, roles) => {
    await m("alex", "Alex Kim", roles === "admin" ? "admin" : "owner"); const r = await post(jordan, path, b); expect(r.status, error(r)).toBeLessThan(300); expect(requests().filter((q) => q.status === "Pending")).toHaveLength(1);
  });
  it("a suspended colleague, or one whose role does not decide it, is nobody", async () => {
    const casey = await m("casey", "Casey Morgan", "admin"); await m("ana", "Ana Silva", "analyst"); await m("owen", "Owen Hart", "owner"); x.dir.memberships.find((y) => y.userId === casey.id)!.status = "Suspended";
    expect(error(await post(jordan, "ws/api-keys", { label: "Writer", scope: "Read/Write", days: 30 }))).toBe(NO_OTHER_ADMIN);
  });
  it("an agent that runs as a service account needs two people, and is refused with one", async () => {
    await m("owen", "Owen Hart", "owner"); expect(error(await post(jordan, "ws/assistant/agents/AG-92/recertify", { reason: "It has a clean record" }))).toBe(fewApproversText(2, 1));
    await m("casey", "Casey Morgan", "admin"); expect((await post(jordan, "ws/assistant/agents/AG-92/recertify", { reason: "It has a clean record" })).status).toBe(200);
  });
  it("on the Regulated plan a colleague who is only a Workspace Admin still decides configuration", async () => {
    x.dir.govPlatform.set(x.NORTH, { tier: "regulated", locks: {} }); await m("casey", "Casey Morgan", "admin"); expect((await post(jordan, "ws/webhooks", { url: "https://hooks.example.com/grc", events: ["issue.created"] })).status).toBe(200);
  });
  it("what needs nobody else still applies at once", async () => {
    expect((await post(jordan, "ws/api-keys", { label: "Reader", scope: "Read", days: 30 })).status).toBe(200);
  });
});
describe("team settings", () => {
  it("are refused without a second admin; requiring single sign-on is accepted and goes to Selvara staff", async () => {
    const loose = await post(jordan, "team/governance/sso.jit", { value: "on", reason: "The committee meets once a year" }); expect([loose.status, error(loose)]).toEqual([409, NEED_SECOND_ADMIN_SETTING]);
    const r = await post(jordan, "team/governance/sso.enforce", { value: "domain", reason: "Everyone signs in through the provider" }); expect(r.status, error(r)).toBe(202); expect(body<{ assisted: boolean }>(r).assisted).toBe(true);
  });
});
describe("in the demonstration", () => {
  const as = (role: string) => appStore.set({ role }); const people = DATA.people; const mcp = ASST.mcp[0].status;
  /** Only Jordan Avery is active: every other persona who could decide is suspended. */
  const alone = () => { DATA.people = [...people.map((p: { name: string }) => ({ ...p, suspended: { at: 1, reason: "Left the site" } })), ...ROLES.map((r) => ({ name: r.person, suspended: { at: 1, reason: "Left the site" } }))].filter((p) => p.name !== "Jordan Avery"); };
  afterEach(() => { DATA.people = people; approvals.set({ list: [] }); ASST.mcp[0].status = mcp; as("admin"); });
  it.each<[string, () => unknown, string]>([
    ["an API key that writes", () => createKey({ label: "Writer", scope: "Read/Write" }), NO_OTHER_ADMIN], ["a webhook", () => addWebhook({ url: "https://hooks.example.com/grc", events: ["issue.created"] }), NO_OTHER_ADMIN],
    ["a new agent", () => createAgent({ name: "Nudger", trigger: "Risk updated", runsAs: "Read-only" }), NO_OTHER_ADMIN_OR_OWNER], ["an MCP grant", () => { ASST.mcp[0].status = "Revoked"; return toggleMcp(0); }, NO_OTHER_ADMIN_OR_OWNER],
    ["a trusted network", () => requestTrustedNet("203.0.113.0/24", "Head office"), NEED_SECOND_ADMIN_SETTING], ["a longer approval window", () => setPolicyWindow(POLICY_WINDOW_MAX_H, "The approvers travel this month"), POLICY_WINDOW_NO_SECOND],
    ["a wider export permission", () => setExportRoles("risk", ["admin", "owner", "analyst", "auditor", "employee"], "The board asked for it"), POLICY_WINDOW_NO_SECOND],
  ])("%s is refused when nobody could approve it, and accepted when somebody could", async (_n, ask, says) => {
    as("admin"); alone(); await expect((async () => ask())()).rejects.toThrow(says); expect(approvals.get().list.filter((a) => a.status === "Pending")).toEqual([]);
    DATA.people = people; await expect((async () => ask())()).resolves.toBeTruthy();
  });
});
