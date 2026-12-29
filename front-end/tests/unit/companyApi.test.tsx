import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RevokeKeyText } from "@/features/api/ApiModals";
import { NewTestPage } from "@/features/api/ApiForms";
import { addWebhook, API, keyRevocable } from "@/features/api/services/api";
import { LayerProvider } from "@/components/shell/LayerProvider";
import { appStore } from "@/lib/store";
import { webhookUrlBlock, WEBHOOK_PORT } from "@/lib/webhookUrl";
import { STEP_UP_AUDITLOG } from "@/lib/exportDatasets";
import { exportPurpose } from "@/lib/exportPolicy";
import { Company, body } from "./companyFixture";
import { mintStepUp } from "./confirmedHandle";
vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/ws/api/new-test", pathname: "/", push: async () => true }) }));

/* The company API's answers, webhook addresses, revoking a key, and the hourly limit on exports of the audit log. Synthetic data only. */
const start = async () => { const c = new Company(); const jordan = await c.member("Jordan", "admin", "Avery"); return { c, jordan }; };

describe("the company API's answers", () => {
  it("name no storage path: a record's files, those kept from earlier versions too, are a number", async () => {
    const { c, jordan } = await start(); const file = (id: string) => ({ id, name: "plan.pdf", size: "1 KB", bytes: 1024, by: jordan.person, byId: jordan.id, at: "2026-12-01", path: `${c.id}/EV-900/${id}.pdf`, sha256: "a".repeat(64), type: "application/pdf" });
    await c.d.ws.tx({ id: jordan.id, name: jordan.person, role: "admin", tenantId: c.id, ip: "" }, c.clock, async (t) => {
      await t.insert("evidence", "EV-900", { id: "EV-900", name: "Continuity plan", attachments: [file("F1"), file("F2")], retained: [{ ...file("F0"), ver: 1, removedInVer: 2, removedBy: jordan.person, removedById: jordan.id, removedAt: "2026-12-02", note: "Superseded" }] });
      await t.insert("evidence", "EV-901", { id: "EV-901", name: "Recorded before files were kept", attachments: [] });
    });
    const { full } = await c.ok<{ full: string }>("POST", "ws/api-keys", { label: "Reporting", scope: "Read", days: 30 }, jordan);
    for (const kind of ["controls", "risks", "issues", "policies", "vendors", "evidence", "ai-systems"]) {
      const r = await c.call("GET", `v1/${kind}`, {}, null, { authorization: `Bearer ${full}` }); expect(r.status, kind).toBe(200); expect(JSON.stringify(r.body), kind).not.toMatch(/"path"|"sha256"|removedBy|\/EV-900\//);
      if (kind === "evidence") expect(body<{ data: object[] }>(r).data).toEqual(expect.arrayContaining([expect.objectContaining({ id: "EV-900", attachments: 2, retained: 1 }), expect.objectContaining({ id: "EV-901", attachments: 0 })]));
    }
  });
});

describe("a webhook's address", () => {
  it("is https on port 443, on the server, the form and the demonstration", async () => {
    expect(["https://hooks.example.com/grc", "https://hooks.example.com:443/grc"].map(webhookUrlBlock)).toEqual([null, null]); expect(webhookUrlBlock("https://hooks.example.com:8443/grc")).toBe(WEBHOOK_PORT); expect(webhookUrlBlock("http://hooks.example.com")).toBe("A valid https URL is required.");
    const { c, jordan } = await start(); await c.member("Casey", "admin", "Morgan"); const add = (url: string) => c.call("POST", "ws/webhooks", { url, events: ["control.failed"] }, jordan);
    const r = await add("https://hooks.example.com:8443/grc"); expect([r.status, body<{ error: string }>(r).error]).toEqual([400, "Use port 443: webhooks are delivered to port 443 only."]); expect((await add("https://hooks.example.com:443/grc")).status).toBe(200);
    appStore.set({ role: "admin" }); await expect(addWebhook({ url: "https://hooks.example.com:8443/grc", events: ["control.failed"] })).rejects.toThrow(WEBHOOK_PORT); expect(API.hooks.some((w) => /8443/.test(w.url))).toBe(false);
  });
});

describe("approving a webhook", () => {
  it("is refused while its address cannot be delivered to; the request can still be rejected", async () => {
    const { c, jordan } = await start(); const casey = await c.member("Casey", "admin", "Morgan"); const me = { id: jordan.id, name: jordan.person, role: "admin", tenantId: c.id, ip: "" };
    const { id } = await c.ok<{ id: string }>("POST", "ws/webhooks", { url: "https://hooks.example.com/grc", events: ["control.failed"] }, jordan);
    await c.d.ws.tx(me, c.clock, async (t) => { const x = (await t.get<{ url: string }>("webhook", id))!; x.data.url = "https://hooks.example.com:8443/grc"; await t.update("webhook", id, x.data, x.version); });
    const { hooks } = await c.ok<{ hooks: { id: string; approvalId: string }[] }>("GET", "ws/data/api", {}, casey); const path = `ws/four-eyes/${hooks[0].approvalId}`;
    const r = await c.call("POST", `${path}/approve`, { reason: "Checked with the team" }, casey); expect([r.status, body<{ error: string }>(r).error]).toEqual([400, `${WEBHOOK_PORT} Reject this request, then add the webhook again.`]);
    await c.ok("POST", `${path}/reject`, { reason: "Wrong port in the address" }, casey); expect(c.logged("webhook.approved")).toHaveLength(0);
  });
});

describe("revoking a key", () => {
  it("is offered for an active key and for an approved one nobody opened yet, and says what happens", () => {
    expect(["Active", "Approved, not yet issued", "Pending approval", "Not approved", "Expired", "Revoked"].map((status) => keyRevocable({ status }))).toEqual([true, true, false, false, false, false]);
    const text = (status: string, prefix: string) => renderToStaticMarkup(<RevokeKeyText k={{ label: "Reporting", status, prefix, requestedBy: "Jordan Avery" }} />);
    expect(text("Active", "sel_northwind_k1_abc…")).toContain("(sel_northwind_k1_abc…)? Any client using this key will immediately lose access.");
    const unissued = text("Approved, not yet issued", "—"); expect(unissued).not.toContain("—"); expect(unissued).not.toContain("Any client"); expect(unissued).toContain("The key was not issued yet. Jordan Avery will no longer be able to open it.");
  });
});

describe("a custom test under Developers", () => {
  it("says that it does not change a control's status, and where a control's own test is built", () => {
    appStore.set({ role: "admin" }); const html = renderToStaticMarkup(<LayerProvider><NewTestPage /></LayerProvider>);
    expect(html).toContain("It does not change the status of a control."); expect(html).toContain('href="/ws/controls/test/new"'); expect(html).toContain("Build custom test");
  });
});

describe("the hourly limit on exports of the audit log", () => {
  it("is said before the person confirms who they are, names when the next hour starts, and each refused export is recorded", async () => {
    const { c, jordan } = await start(); const make = async (format: string) => c.ok("POST", "ws/auditlog/exports", { format, stepUp: await mintStepUp(c.d, jordan.cookie, exportPurpose(STEP_UP_AUDITLOG)) }, jordan); const out = (path = "exports") => c.call("POST", `ws/auditlog/${path}`, { format: "json", stepUp: "not-confirmed" }, jordan);
    expect(body<{ code: string }>(await out()).code).toBe("STEP_UP_REQUIRED"); // below the limit: confirm first
    for (let i = 0; i < 10; i++) await make("json");
    const next = new Date((Math.floor(c.clock / 3600_000) + 1) * 3600_000).toISOString().slice(11, 16);
    const r = await out(); expect([r.status, body<{ error: string }>(r).error]).toEqual([400, `At most 10 exports an hour. You can export again from ${next} UTC.`]); expect(body<{ code?: string }>(r).code).toBeUndefined();
    expect((await out("packages")).status).toBe(400); expect(c.logged("auditlog.export.refused").map((x) => x.target)).toEqual(["audit log: more than 10 exports this hour", "evidence package: more than 10 exports this hour"]);
    expect(c.logged("auditlog.exported")).toHaveLength(10);
    c.clock += 3600_000; jordan.cookie = await c.login(jordan.email); expect(body<{ code: string }>(await out()).code).toBe("STEP_UP_REQUIRED"); await make("csv");
  });
  it("holds for exports made at the same time: the one over it gets the same answer and is recorded", async () => {
    const { c, jordan } = await start(); const token = () => mintStepUp(c.d, jordan.cookie, exportPurpose(STEP_UP_AUDITLOG)); const send = (stepUp: string) => c.call("POST", "ws/auditlog/exports", { format: "json", stepUp }, jordan);
    for (let i = 0; i < 9; i++) expect((await send(await token())).status).toBe(200);
    const two = [await token(), await token()]; const got = await Promise.all(two.map(send)); // both read nine, then take turns
    expect(got.map((r) => r.status).sort()).toEqual([200, 400]); expect(body<{ error: string }>(got.find((r) => r.status === 400)!).error).toMatch(/^At most 10 exports an hour\. You can export again from \d\d:\d\d UTC\.$/);
    expect(c.logged("auditlog.export.refused")).toHaveLength(1); expect(c.logged("auditlog.exported")).toHaveLength(10);
  });
});
