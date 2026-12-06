import { expect, test, type Browser, type ConsoleMessage } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";

/* Low findings, batch 6b, in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins
   (apiServer.ts). GAP-020 (owner decision): on an approved policy waiting to be published, a Company Admin names another approver with a
   reason; the dialog offers only eligible people. GAP-024: management revokes the external auditor's access with a reason, and the engagement
   stays open at its stage, ready to be given access again. Synthetic people and company only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: import("@playwright/test").Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);

async function as(browser: Browser, api: ApiServer, cookie: string, to: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie);
  await page.goto("/ws/work"); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await push(page, to);
  return { page, errors, close: () => ctx.close() };
}
const log = (api: ApiServer, action: string) => api.store.auditLog.filter((x) => x.action === action).map((x) => `${x.actor}: ${x.target}`);
const ok = async (api: ApiServer, method: string, path: string, body: Record<string, unknown>, cookie: string) => {
  const r = await api.call(method, path, body, cookie); expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r.body as Record<string, unknown>;
};

test("GAP-020: a Company Admin names another approver for an approved policy, with a reason", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); // writes and owns the policy
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart"); // the approver, then away
  await api.member("taylor@northwind.example", "owner", "Taylor Reed");
  const id = (await ok(api, "POST", "ws/policies", { name: "Acceptable use", body: "Use company systems for work.", cycle: 12 }, jordan.cookie)).id as string;
  await ok(api, "POST", `ws/policies/${id}/submit`, { approverId: owen.id }, jordan.cookie);
  const r = await ok(api, "POST", `ws/policies/${id}/review`, {}, owen.cookie);
  await ok(api, "POST", `ws/policies/${id}/approve`, { reason: "Reviewed against ISO A.5.10", hash: r.hash }, owen.cookie);

  const p = await as(browser, api, casey.cookie, `/ws/policies/${id}`);
  await expect(p.page.getByText("Owen Hart (Control, Policy and Risk Owner)")).toBeVisible({ timeout: 30_000 });
  await p.page.getByRole("button", { name: "Change approver" }).click();
  const dlg = p.page.getByRole("dialog", { name: "Change approver" });
  await expect(dlg.getByLabel("New approver")).toContainText("Taylor Reed"); // not Casey herself, not Jordan (author and owner), not Owen (already named)
  await dlg.getByLabel("Reason").fill("away");
  await dlg.getByRole("button", { name: "Change approver" }).click();
  await expect(dlg.getByText("Give a reason of at least 10 characters.")).toBeVisible();
  await dlg.getByLabel("Reason").fill("Owen is on extended leave until March");
  await dlg.getByRole("button", { name: "Change approver" }).click();
  await expect(p.page.getByText("Taylor Reed is now the approver")).toBeVisible({ timeout: 30_000 });
  await expect(p.page.getByText("Taylor Reed (Control, Policy and Risk Owner)")).toBeVisible({ timeout: 30_000 });
  expect(log(api, "policy.approver.changed")).toEqual([`Casey Morgan: ${id} v1.0, approved by Owen Hart: Owen Hart → Taylor Reed; reason: Owen is on extended leave until March`]);
  expect(p.errors).toEqual([]);
  await p.close();
});

test("GAP-024: management revokes auditor access with a reason; the engagement stays open and can be sent again", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const mo = await api.member("mo@audit.example", "auditor", "Mo Reyes");
  const id = (await ok(api, "POST", "ws/audits", { name: "ISO 27001 surveillance" }, jordan.cookie)).id as string;
  const until = new Date(Date.now() + 20 * 86400_000).toISOString().slice(0, 10);
  await ok(api, "POST", `ws/audits/${id}/auditor-access`, { auditorId: mo.id, until }, jordan.cookie);
  await ok(api, "POST", `ws/audits/${id}/information-requests`, { item: "Access review records for Q3" }, mo.cookie); // an open request blocks Complete

  const p = await as(browser, api, jordan.cookie, `/ws/audits/${id}`);
  await expect(p.page.getByText("Auditor access granted")).toBeVisible({ timeout: 30_000 });
  await p.page.getByRole("button", { name: "Revoke auditor access" }).click();
  const dlg = p.page.getByRole("dialog", { name: "Revoke auditor access" });
  await dlg.getByLabel("Reason for revoking access").fill("short");
  await dlg.getByRole("button", { name: "Revoke access" }).click();
  await expect(dlg.getByText("Reason for revoking access must be at least 10 characters.")).toBeVisible();
  await dlg.getByLabel("Reason for revoking access").fill("Conflict of interest found at the audit firm");
  await dlg.getByRole("button", { name: "Revoke access" }).click();
  await expect(p.page.getByText("Auditor access revoked; the engagement stays open")).toBeVisible({ timeout: 30_000 });
  await expect(p.page.getByText("Auditor access revoked", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(p.page.getByText(/revoked \d{4}-\d{2}-\d{2} by Jordan Avery: Conflict of interest found at the audit firm/)).toBeVisible();
  await expect(p.page.getByRole("button", { name: "Send to auditor" })).toBeVisible();
  await expect(p.page.getByRole("button", { name: "Revoke auditor access" })).toHaveCount(0);
  const a = ((await api.call("GET", "ws/data/audits", {}, jordan.cookie)).body as { audits: { id: string; stage: string; irs: { status: string }[] }[] }).audits.find((x) => x.id === id)!;
  expect(a.stage).toBe("Fieldwork"); expect(a.irs.map((x) => x.status)).toEqual(["Open"]);
  expect(log(api, "audit.auditor.access.revoked")).toEqual([`Jordan Avery: ${id} ISO 27001 surveillance: Mo Reyes (granted until ${until}) by Jordan Avery; the engagement stays at Fieldwork; reason: Conflict of interest found at the audit firm`]);
  expect(((await api.call("GET", "ws/data/audits", {}, mo.cookie)).body as { audits: unknown[] }).audits).toEqual([]);
  expect(p.errors).toEqual([]);
  await p.close();
});
