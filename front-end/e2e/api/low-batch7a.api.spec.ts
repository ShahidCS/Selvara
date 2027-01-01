import { expect, test, type Browser, type ConsoleMessage } from "@playwright/test";
import { ApiServer, settle } from "./apiServer";
import { onePagePdf } from "../../tests/unit/pdfFixture";

/* Low findings, batch 7a, in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins
   (apiServer.ts). GAP-062 (owner decision): a member who subscribes on the Trust Center page gets an in-app notice when a document is made
   public, and unsubscribes there. GAP-023: an audit finding closes with the issue it became, and the engagement shows how. GAP-052 (owner
   decision): a library answer is edited from its drawer; a verified one says it will be unpublished. Synthetic people and company only. */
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

/** A Trust Center visitor (Viewer role) lands on the member page itself. */
async function visitor(browser: Browser, api: ApiServer, cookie: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie);
  await page.goto("/ws/trust"); await settle(page);
  return { page, errors, close: () => ctx.close() };
}

test("GAP-062: a member subscribes on the Trust Center page, is told in the app when a document is made public, and unsubscribes", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const val = await api.member("val@customer.example", "viewer", "Val Viewer");
  const v = await visitor(browser, api, val.cookie);
  await v.page.getByRole("button", { name: "Subscribe to updates" }).click({ timeout: 60_000 });
  const dlg = v.page.getByRole("dialog", { name: "Subscribe to updates" });
  await expect(dlg.getByText("You get a notice in Selvara each time the company makes a document public. You can unsubscribe on this page at any time.")).toBeVisible();
  await dlg.getByRole("button", { name: "Subscribe" }).click();
  await expect(v.page.getByText("Subscribed to Trust Center updates")).toBeVisible({ timeout: 30_000 });
  await expect(v.page.getByText("Subscribed to updates", { exact: true })).toBeVisible({ timeout: 30_000 });
  // Jordan publishes a document publicly and Casey approves it: Val is told in the app
  const { id } = (await ok(api, "POST", "ws/trust/resources", { name: "SOC 2 report" }, jordan.cookie)) as { id: string };
  expect((await api.upload(`ws/trust/resources/${id}/file`, "soc2.pdf", onePagePdf(), jordan.cookie)).status).toBe(200); expect(((await ok(api, "POST", `ws/trust/resources/${id}/visibility`, {}, jordan.cookie)) as { pending: boolean }).pending).toBe(true);
  const ap = ((await api.call("GET", "ws/data/trust", {}, jordan.cookie)).body as { approvals: { id: string; kind: string }[] }).approvals.find((a) => a.kind === "trust.publish")!;
  await ok(api, "POST", `ws/four-eyes/${ap.id}/approve`, { reason: "Checked the report is the final one" }, casey.cookie);
  expect(api.store.notices.filter((n) => n.userId === val.id).map((n) => n.text)).toContain('The Trust Center published "SOC 2 report". Open it to read the document.');
  expect(log(api, "trust.updates.members_told")).toEqual(["System: SOC 2 report: 1 member subscriber(s) told in the app"]); // recorded by the system, with the number told (never who)
  // Val stops it on the same page
  await v.page.getByRole("button", { name: "Unsubscribe" }).click();
  await expect(v.page.getByText("Unsubscribed from Trust Center updates")).toBeVisible({ timeout: 30_000 });
  await expect(v.page.getByRole("button", { name: "Subscribe to updates" })).toBeVisible({ timeout: 30_000 });
  expect(log(api, "trust.unsubscribed")).toEqual(["Val Viewer: Val Viewer"]);
  expect(v.errors).toEqual([]);
  await v.close();
});

test("GAP-023: the finding closes with its issue, and the engagement's Findings tab says how", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const mo = await api.member("mo@audit.example", "auditor", "Mo Reyes");
  const aid = (await ok(api, "POST", "ws/audits", { name: "ISO 27001 surveillance" }, jordan.cookie)).id as string;
  const until = new Date(Date.now() + 20 * 86400_000).toISOString().slice(0, 10);
  await ok(api, "POST", `ws/audits/${aid}/auditor-access`, { auditorId: mo.id, until }, jordan.cookie);
  await ok(api, "POST", `ws/audits/${aid}/findings`, { title: "Leavers keep access for several weeks", sev: "Medium" }, mo.cookie);
  const fid = ((await api.call("GET", "ws/data/audits", {}, jordan.cookie)).body as { audits: { id: string; findings: { id: string }[] }[] }).audits.find((x) => x.id === aid)!.findings[0].id;
  const iid = (await ok(api, "POST", `ws/audits/${aid}/findings/${fid}/issue`, {}, jordan.cookie)).issue as string;
  await ok(api, "POST", `ws/issues/${iid}/status`, { status: "Closed" }, jordan.cookie);

  const p = await as(browser, api, jordan.cookie, `/ws/audits/${aid}`);
  await p.page.getByRole("tab", { name: "Findings" }).click({ timeout: 30_000 });
  const row = p.page.getByRole("row").filter({ hasText: "Leavers keep access for several weeks" });
  await expect(row.getByText("Closed", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(row.getByText(`issue ${iid} closed`, { exact: true })).toBeVisible();
  expect(log(api, "audit.finding.closed")).toEqual([`Jordan Avery: ${aid} ${fid}: issue ${iid} closed by Jordan Avery`]);
  expect(p.errors).toEqual([]);
  await p.close();
});

test("GAP-052: an employee edits a verified library answer from its drawer, told it is unverified until verified again", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const priya = await api.member("priya@northwind.example", "employee", "Priya Nair");
  await ok(api, "POST", "ws/answer-library", { q: "Do you encrypt data at rest?", a: "Yes, with AES-256." }, casey.cookie);
  const id = ((await api.call("GET", "ws/data/questionnaires", {}, casey.cookie)).body as { answers: { id: string }[] }).answers[0].id;
  await ok(api, "POST", `ws/answer-library/${id}/verify`, {}, owen.cookie);

  const p = await as(browser, api, priya.cookie, "/ws/questionnaires");
  await p.page.getByRole("tab", { name: "Answer library" }).click({ timeout: 30_000 });
  await p.page.getByRole("table", { name: "Answer library", exact: true }).getByText("Do you encrypt data at rest?").click();
  await p.page.getByRole("button", { name: "Edit" }).click();
  const dlg = p.page.getByRole("dialog", { name: "Edit library answer" });
  await expect(dlg.getByText("This answer is verified. Saving a change makes it unverified until a different admin or owner verifies it again.")).toBeVisible();
  await dlg.getByLabel("Answer").fill("");
  await dlg.getByRole("button", { name: "Save changes" }).click();
  await expect(dlg.getByText("Answer is required.")).toBeVisible();
  await dlg.getByLabel("Answer").fill("Yes, with AES-256 and keys held in a managed KMS.");
  await dlg.getByRole("button", { name: "Save changes" }).click();
  await expect(p.page.getByText("Answer saved; it is unverified until a different admin or owner verifies it again")).toBeVisible({ timeout: 30_000 });
  const a = ((await api.call("GET", "ws/data/questionnaires", {}, casey.cookie)).body as { answers: { id: string; a: string; verified: boolean; editedBy: string }[] }).answers.find((x) => x.id === id)!;
  expect(a).toMatchObject({ a: "Yes, with AES-256 and keys held in a managed KMS.", verified: false, editedBy: "Priya Nair" });
  expect(log(api, "answer.edited")).toEqual(["Priya Nair: Do you encrypt data at rest? (unverified until verified again)"]);
  expect(p.errors).toEqual([]);
  await p.close();
});
