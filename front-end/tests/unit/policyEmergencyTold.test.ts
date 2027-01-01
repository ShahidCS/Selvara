import { beforeEach, describe, expect, it } from "vitest";
import { body, error, world, type Who, type World } from "./identityHarness";
import type { PolicyReading } from "@/lib/policyReading";
import { runTick } from "@/server/scheduler";
import { appStore } from "@/lib/store";
import { demoNoticesFor } from "@/lib/demoNotices";
import { createPolicy, decideException, emergencyPublish, findPolicy, lapseEmergencies, openException } from "@/features/policies/services/policies";

/* One emergency change of a policy waits at a time (SOD_MATRIX section 5), so whoever published it and the policy's owner hear how it ended:
   approved, rejected or not decided in time. Synthetic people and companies only. */
const WHY = "Active incident on the estate, act now"; const DECIDED = /emergency change PX-1/i;
describe("the server", () => {
  let x: World; let jordan: Who; let casey: Who; let owen: Who; let id = "";
  const ok = (r: { status: number; body?: unknown }) => { expect(r.status, JSON.stringify(r.body)).toBe(200); return r; };
  const urgent = (by: Who) => x.call("POST", `ws/policies/${id}/emergency`, { reason: WHY }, by.cookie);
  beforeEach(async () => {
    x = world(); const m = (e: string, n: string, r: string) => x.member(`${e}@northwind.example`, n, [x.NORTH, r]); jordan = await m("jordan", "Jordan Avery", "admin"); casey = await m("casey", "Casey Morgan", "admin"); owen = await m("owen", "Owen Hart", "owner");
    id = body<{ id: string }>(ok(await x.call("POST", "ws/policies", { name: "Access policy", body: "Access is reviewed every quarter by its owner.", cycle: 12 }, owen.cookie))).id;
    ok(await urgent(jordan)); expect(error(await urgent(casey))).toMatch(/PX-1.*still waits/);
  });
  const decide = async (decision: string) => {
    const { hash } = body<PolicyReading>(ok(await x.call("POST", `ws/policies/${id}/exceptions/PX-1/review`, {}, casey.cookie)));
    ok(await x.call("POST", `ws/policies/${id}/exceptions/PX-1`, { decision, reason: "Checked against the incident record.", hash }, casey.cookie));
  };
  const said = (w: Who) => x.told(w.id, DECIDED).map((n) => [n.text, n.link]);
  it("approved: both are told once, and the person who decided is not", async () => {
    await decide("approve"); const text = `Casey Morgan approved emergency change PX-1 (v1.0) of policy ${id} Access policy.`;
    expect(said(jordan)).toEqual([[text, `/ws/policies/${id}`]]); expect(said(owen)).toEqual([[text, `/ws/policies/${id}`]]); expect(said(casey)).toEqual([]);
  });
  it("rejected: with the reason", async () => {
    await decide("reject"); for (const w of [jordan, owen]) expect(said(w)).toEqual([[expect.stringMatching(/^Casey Morgan rejected emergency change PX-1 \(v1\.0\) of policy \S+ Access policy: Checked against the incident record\. Open it to see which version is in force\.$/), `/ws/policies/${id}`]]);
  });
  it("not decided in time: both are told once, also when it is the publisher's own visit that records it", async () => {
    x.w.clock += 9 * 86_400_000; ok(await x.call("GET", "ws/data/policies", {}, await x.signIn(jordan.email))); await runTick(x.d); await runTick(x.d);
    const LAPSED = /not approved within the deadline/; for (const w of [jordan, owen]) expect(x.told(w.id, LAPSED).map((n) => n.link)).toEqual([`/ws/policies/${id}`]); expect(x.told(casey.id, LAPSED)).toEqual([]);
  });
});
describe("the demonstration", () => {
  const as = (role: string) => appStore.set({ role }); const told = (name: string, id: string) => demoNoticesFor(name).filter((n) => n.path === `/ws/policies/${id}` && /emergency change/i.test(n.text)).map((n) => n.text);
  const waiting = async (name: string) => { as("owner"); const { id } = await createPolicy({ name, body: "Access is reviewed every quarter by its owner.", cycle: 12 }) as { id: string }; as("admin"); await emergencyPublish(id, WHY); return id; };
  it.each([["approve", /^Casey Morgan approved emergency change PX-1/], ["reject", /^Casey Morgan rejected emergency change PX-1 .*: Checked against the incident record\. /]] as const)("%s: the same people are told once", async (how, text) => {
    const id = await waiting(`Told policy ${how}`); as("admin2"); const r = await openException(id, "PX-1"); await decideException(id, "PX-1", how, "Checked against the incident record", r.hash);
    for (const n of ["Jordan Avery", "Owen Hart"]) expect(told(n, id)).toEqual([expect.stringMatching(text)]); expect(told("Casey Morgan", id)).toEqual([]);
  });
  it("not decided in time: the same people are told once", async () => {
    const id = await waiting("Told policy late"); findPolicy(id).exceptions[0].dueBy = "2000-01-03"; as("admin"); lapseEmergencies(); lapseEmergencies();
    for (const n of ["Jordan Avery", "Owen Hart"]) expect(told(n, id)).toEqual([expect.stringMatching(/not approved within the deadline/)]);
  });
});
