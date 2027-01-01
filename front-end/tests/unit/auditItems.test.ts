import { describe, expect, it } from "vitest";
import { actionableFor } from "@/lib/approvalsWaiting";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { engagement, type Who } from "./engagementFixture";

/* An item of an engagement's request list asked from a person: the notice says what to send and to whom, and it is their task in My Work until
   it is received (owner decision of 2026-12-29). Synthetic data only. */
type Task = { id: string; kind: string; title: string; detail: string; path: string | null };
describe("an audit's request list", () => {
  it("tells the person what to send and to whom, and keeps a task until it is received", async () => {
    const { co, jordan, owen, priya, aud } = await engagement(); const tasks = async (u: Who) => (await co.get<{ tasks: Task[] }>(u, "data/actionable")).tasks.filter((t) => t.kind === "audit-item");
    const { id } = await co.post<{ id: string }>(jordan, `audits/${aud}/pbc`, { item: "Signed access review", ownerId: priya.id });
    expect(co.told(priya).at(-1)).toBe("Jordan Avery asked you for audit evidence (ISO 27001 surveillance): Signed access review. Send it to Jordan Avery, who records it as received.");
    expect(co.store.notices.filter((n) => n.userId === priya.id).at(-1)).toMatchObject({ link: "/ws/work" });
    expect(await tasks(priya)).toEqual([expect.objectContaining({ id: `audit-item:${aud}:${id}`, title: "Send to Jordan Avery: Signed access review", detail: `${id}, ISO 27001 surveillance. They record it as received.`, path: null })]);
    const mine = await co.post<{ id: string }>(jordan, `audits/${aud}/pbc`, { item: "Management review", ownerId: jordan.id }); // asked of themselves: no notice
    expect(await tasks(jordan)).toEqual([expect.objectContaining({ id: `audit-item:${aud}:${mine.id}`, title: "Collect for the audit: Management review", path: `/ws/audits/${aud}` })]); expect(await tasks(owen)).toEqual([]);
    await co.post(jordan, `audits/${aud}/pbc/${id}/advance`); expect(await tasks(priya)).toHaveLength(1); await co.post(jordan, `audits/${aud}/pbc/${id}/advance`); expect(await tasks(priya)).toEqual([]);
  });
  it("an auditor's copy of the list says nothing about who asked, and an older item names no one", async () => {
    const { co, jordan, priya, morgan, aud, grant } = await engagement(); await grant(morgan); const { id } = await co.post<{ id: string }>(jordan, `audits/${aud}/pbc`, { item: "Signed access review", ownerId: priya.id });
    const seen = (await co.get<{ audits: { pbc: object[] }[] }>(morgan, "data/audits")).audits[0].pbc; expect(seen).toEqual([{ id, item: "Signed access review", owner: "Priya Nair", status: "Requested" }]);
    await co.ws.tx({ id: jordan.id, name: jordan.name, role: "admin", tenantId: co.id, ip: "" }, co.clock, async (t) => { const x = (await t.get<{ pbc: { by?: string; byId?: string }[] }>("audit", aud))!; for (const p of x.data.pbc) { delete p.by; delete p.byId; } await t.update("audit", aud, x.data, x.version); });
    expect((await co.get<{ tasks: Task[] }>(priya, "data/actionable")).tasks.find((t) => t.kind === "audit-item")?.title).toBe("Send to a Company Admin or Process Owner: Signed access review");
  });
  it("the demonstration lists the same tasks", () => {
    appStore.set({ role: "owner" }); const open = DATA.audits.flatMap((a) => (a.stage === "Complete" ? [] : a.pbc)).filter((p: { owner: string; status: string }) => p.owner === "O. Hart" && p.status !== "Received");
    expect(open.length).toBeGreaterThan(0); expect(actionableFor("owner").tasks.filter((t) => t.kind === "audit-item")).toHaveLength(open.length);
  });
});
