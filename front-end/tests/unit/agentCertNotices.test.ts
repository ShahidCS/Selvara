import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, type Actor } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { runTick } from "@/server/scheduler";
import { AGENTS_PAGE, certDueText, certEndedText } from "@/lib/agentCerts";
import { ASST, findAgent, sweepCertifications } from "@/features/assistant/services/assistant";
import { DAY_MS } from "@/features/assistant/lib/autonomy";
import { DATA } from "@/lib/data";
import { ADMIN_ROLE, memberRole } from "@/lib/teamRoles";
import { demoNoticesFor } from "@/lib/demoNotices";

/* The end of an acting AI agent's certification (SOD_MATRIX section 11): company admins are told 14 days before it, and when the agent is
   lowered. Synthetic people and agents only. */
const T0 = Date.UTC(2027, 0, 15, 4, 7);
const U = { jordan: "11111111-1111-4111-8111-111111111111", casey: "22222222-2222-4222-8222-222222222222", owen: "33333333-3333-4333-8333-333333333333", eve: "44444444-4444-4444-8444-444444444444" };
let clock = T0; let d: Deps; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const sys = (): Actor => ({ id: "", name: "System", role: "system", tenantId: ACME, ip: "system" });
const told = (id: string) => store.notices.filter((n) => n.userId === id && /AI agent/.test(n.text)).map((n) => [n.text, n.link]);
const agent = async () => (await d.ws!.tx(sys(), clock, (t) => t.get<{ autonomy: string }>("agent", "AG-1")))!.data;
beforeEach(async () => {
  clock = T0; store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth: new MemoryAuth(() => clock), store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: "https://app.example.test", rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
  for (const [k, role] of [["jordan", "admin"], ["casey", "admin"], ["owen", "owner"], ["eve", "employee"]] as const) { await store.insertProfile({ id: U[k], email: `${k}@acme.example`, person: k, status: "Active", requestedAt: clock }); dir.addMember(ACME, U[k], role); }
  await d.ws!.tx(sys(), clock, async (t) => { for (const [id, autonomy, days] of [["AG-1", "Acts (logged)", 20], ["AG-2", "Suggests only", 0]] as const)
    await t.insert("agent", id, { id, name: id === "AG-1" ? "Risk nudger" : "Weekly note", trigger: "Risk updated", runsAs: "Read-only", autonomy, status: "Active", createdBy: "jordan", createdById: U.jordan, createdAt: clock, ...(days ? { certifiedUntil: clock + days * DAY_MS, certifiedBy: "casey" } : {}) }); });
});
const day = async (n: number) => { clock = T0 + n * DAY_MS; await runTick(d, ["agent-certification"]); };

describe("the daily check of agents' certifications", () => {
  it("tells every company admin once, 14 days before the end, and nobody else", async () => {
    await day(5); expect(told(U.jordan)).toEqual([]);
    await day(6); await day(7); await day(12); const text = certDueText([{ name: "Risk nudger", until: T0 + 20 * DAY_MS }]); expect(text).toMatch(/until 2027-02-04/);
    for (const id of [U.jordan, U.casey]) expect(told(id)).toEqual([[text, AGENTS_PAGE]]);
    for (const id of [U.owen, U.eve]) expect(told(id)).toEqual([]);
    expect(store.auditLog.filter((x) => x.action === "assistant.agent.recertification_due")).toHaveLength(1);
  });
  it("lowers the agent on the day it ends, without anyone opening the page, and tells the admins once", async () => {
    await day(20); expect((await agent()).autonomy).toBe("Suggests only"); await day(21);
    for (const id of [U.jordan, U.casey]) expect(told(id)).toEqual([[certEndedText(["Risk nudger"]), AGENTS_PAGE]]);
    expect(told(U.owen)).toEqual([]); expect(store.auditLog.filter((x) => x.action === "assistant.agent.autonomy_lowered")).toHaveLength(1);
  });
  it("many agents make one notice for each admin, and one audit entry for each agent", async () => {
    await d.ws!.tx(sys(), clock, async (t) => { for (let i = 10; i < 30; i++) await t.insert("agent", `AG-${i}`, { id: `AG-${i}`, name: `Helper ${i}`, trigger: "Risk updated", runsAs: "Read-only", autonomy: "Acts (logged)", status: i % 2 ? "Paused" : "Active", createdBy: "jordan", createdById: U.jordan, createdAt: clock, certifiedUntil: clock + 10 * DAY_MS, certifiedBy: "casey" }); });
    await day(0); expect(told(U.jordan)).toHaveLength(1); expect(told(U.jordan)[0][0]).toMatch(/^20 AI agents may act on their own until their certifications end: "Helper \d+" \(2027-01-25\), .* and 17 more\. Recertify/);
    await day(1); expect(told(U.jordan)).toHaveLength(1);
    await day(10); const now = told(U.jordan).filter(([x]) => /only suggest changes/.test(String(x)) && /ran out/.test(String(x))); expect(now).toHaveLength(1); expect(now[0][0]).toMatch(/^20 AI agents now only suggest changes.*and 17 more/);
    expect(store.auditLog.filter((x) => x.action === "assistant.agent.autonomy_lowered")).toHaveLength(20); expect(store.auditLog.filter((x) => x.action === "assistant.agent.recertification_due")).toHaveLength(21);
  });
});

describe("the demonstration", () => {
  const was = JSON.stringify(ASST.agents); afterEach(() => { ASST.agents.splice(0, ASST.agents.length, ...JSON.parse(was)); });
  it("tells the company admins the same, once each", () => {
    const a = findAgent("AG1")!; ASST.agents.splice(0, ASST.agents.length, a); const until = a.certifiedUntil!; const mine = (who: string) => demoNoticesFor(who).filter((n) => n.text.includes(`"${a.name}"`)).map((n) => n.text).reverse();
    sweepCertifications(until - 15 * DAY_MS); expect(mine("Jordan Avery")).toEqual([]);
    sweepCertifications(until - 14 * DAY_MS); sweepCertifications(until - 3 * DAY_MS); expect(mine("Jordan Avery")).toEqual([certDueText([{ name: a.name, until }])]);
    sweepCertifications(until + 1); expect(a.autonomy).toBe("Suggests only"); expect(mine("Jordan Avery")).toEqual([certDueText([{ name: a.name, until }]), certEndedText([a.name])]); for (const x of DATA.people.filter((y) => memberRole(y) === ADMIN_ROLE)) expect(mine(x.name), x.name).toHaveLength(2); expect(mine("Owen Hart")).toEqual([]);
  });
});
