import { describe, expect, it } from "vitest";
import type { Actionable } from "@/lib/actionable";
import { body, Company, type Who } from "./companyFixture";

/** A request for a new vendor: the people who may decide it are told once and have it in My Work; whoever asked follows its state there. */
const work = (c: Company, who: Who) => c.ok<Actionable>("GET", "ws/data/actionable", {}, who);
const tasks = async (c: Company, who: Who) => (await work(c, who)).tasks.filter((t) => t.kind === "vendor-request");
async function start() {
  const c = new Company();
  const [jordan, casey, owen, ana, eve, ola] = [await c.member("Jordan", "admin", "Avery"), await c.member("Casey", "admin", "Morgan"), await c.member("Owen", "owner", "Hart"), await c.member("Ana", "analyst", "Ruiz"), await c.member("Eve", "employee", "Member"), await c.member("Ola", "auditor", "Reid")];
  const ask = (who: Who, name: string, crit = "Medium") => c.ok<{ id: string }>("POST", "ws/vendor-requests", { name, cat: "Cloud", crit, reason: "Synthetic purpose" }, who);
  c.store.notices.length = 0; return { c, jordan, casey, owen, ana, eve, ola, ask };
}

describe("a request for a new vendor", () => {
  it("tells every admin and owner once, with a link to Vendors, and nobody else", async () => {
    const { c, jordan, casey, owen, ana, eve, ola, ask } = await start(); await ask(eve, "Example Analytics", "High");
    const text = "Eve Member asked for a new vendor: Example Analytics (High tier). Approve or decline it in Vendors.";
    for (const w of [jordan, casey, owen]) expect(c.store.notices.filter((n) => n.userId === w.id)).toEqual([expect.objectContaining({ text, link: "/ws/vendors" })]);
    for (const w of [ana, eve, ola]) expect(c.told(w)).toEqual([]);
    expect(c.logged("vendor.requested")).toHaveLength(1);
  });
  it("is a decision in My Work for the people who may decide it, never for the person who asked", async () => {
    const { c, jordan, casey, owen, ana, eve, ask } = await start(); const { id } = await ask(jordan, "Example Hosting", "Critical");
    expect(c.told(jordan)).toEqual([]); expect(await tasks(c, jordan)).toEqual([]);
    for (const w of [casey, owen]) expect(await tasks(c, w)).toEqual([expect.objectContaining({ id: `vendor-request:${id}`, title: "Decide vendor request: Example Hosting", path: "/ws/vendors", decision: true, due: null, sev: "High" })]);
    for (const w of [ana, eve]) expect(await tasks(c, w)).toEqual([]);
    // once its approval has started, only that approval waits
    await c.member("Lee", "owner", "Park"); await c.member("Sam", "owner", "Cole");
    expect((await c.call("POST", `ws/vendor-requests/${id}/approve`, {}, casey)).status).toBe(200);
    expect(await tasks(c, casey)).toEqual([]); const owens = (await work(c, owen)).tasks;
    expect(owens.filter((t) => t.kind === "vendor-request")).toEqual([]); expect(owens.filter((t) => t.kind === "approval")).toHaveLength(1);
  });
  it("is followed by the person who asked, in My Work, until and after it is decided", async () => {
    const { c, casey, eve, ana, ask } = await start(); const a = await ask(eve, "Example One"); const b = await ask(eve, "Example Two");
    const mine = async (w: Who) => (await work(c, w)).vendorRequests;
    const row = (id: string, name: string, status: string) => ({ id, name, tier: "Medium", at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), status });
    expect(await mine(eve)).toEqual([row(b.id, "Example Two", "Pending"), row(a.id, "Example One", "Pending")]);
    await c.ok("POST", `ws/vendor-requests/${b.id}/approve`, {}, casey); await c.ok("POST", `ws/vendor-requests/${a.id}/dismiss`, { reason: "A similar vendor is in use" }, casey);
    expect(await mine(eve)).toEqual([row(b.id, "Example Two", "Approved"), { ...row(a.id, "Example One", "Rejected"), reason: "A similar vendor is in use" }]);
    expect(await mine(ana)).toEqual([]); expect(await mine(casey)).toEqual([]); expect(await tasks(c, casey)).toEqual([]);
    expect(c.store.notices.filter((n) => n.userId === eve.id).map((n) => [n.text, n.link])).toEqual(expect.arrayContaining([["Your request for the vendor Example Two was approved.", "/ws/work"], ["Your request for the vendor Example One was declined: A similar vendor is in use.", "/ws/work"]]));
    expect((await work(c, eve)).counts.open).toBe(0);
  });
  it("the person who declines their own request is not told what they did, and still sees its state", async () => {
    const { c, jordan, ask } = await start(); const { id } = await ask(jordan, "Example Hosting");
    await c.ok("POST", `ws/vendor-requests/${id}/dismiss`, { reason: "Not needed any more" }, jordan); expect(c.told(jordan)).toEqual([]);
    expect((await work(c, jordan)).vendorRequests).toEqual([expect.objectContaining({ id, status: "Rejected" })]);
  });
  it("a refused request tells nobody", async () => {
    const { c, casey, eve, ask } = await start(); await ask(eve, "Example One");
    const r = await c.call("POST", "ws/vendor-requests", { name: "example one", reason: "Again" }, eve); expect(r.status, JSON.stringify(body(r))).toBe(400);
    expect(c.told(casey)).toHaveLength(1);
  });
});
