import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import type { MemoryWsStore } from "@/server/ws/store";
import { ApiServer, settle } from "./apiServer";

/* Low findings, batch 5a, in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins
   (apiServer.ts). GAP-033: an acceptance past its date shows the risk as Expired in the register and on its page, which offer accepting it
   again or reopening it, never submitting it. GAP-034: the acceptance form names the person recording it and their app role, and shows the
   ladder title only as what the rating requires. GAP-031: Add risk does not offer the treatment Accept. Synthetic people and company only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const DEV_ONLY = /_clientMiddlewareManifest/;
const WHY = "Residual exposure is low and within the agreed appetite";

/** A page signed in as `cookie`, opened on `to` through the app's own navigation (as a click does); console errors are collected. */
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
const ok = async (api: ApiServer, method: string, path: string, body: Record<string, unknown>, cookie: string) => {
  const r = await api.call(method, path, body, cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body as Record<string, unknown>;
};
const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test("GAP-033 and GAP-034: an expired acceptance shows Expired, and accepting it again names the recorder and their role", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const lee = await api.member("lee@northwind.example", "analyst", "Lee Park");
  // the person who adds a risk never records its acceptance (SoD): an analyst adds it, an admin accepts it
  await ok(api, "POST", "ws/risks", { title: "Shadow IT tools", ownerId: owen.id, treat: "Mitigate", l: 3, i: 3, rl: 2, ri: 3 }, lee.cookie); // residual 6 Medium
  // phase 4d: the assessment is approved before it is accepted (mapped to a control, submitted by the analyst, approved by an admin)
  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }, jordan.cookie);
  await ok(api, "POST", "ws/risks/RK-01/controls", { controlId: "GOV-1" }, lee.cookie);
  await ok(api, "POST", "ws/risks/RK-01/submit", {}, lee.cookie);
  await ok(api, "POST", "ws/risks/RK-01/approve", {}, casey.cookie);
  await ok(api, "POST", "ws/risks/RK-01/accept", { why: WHY, until: iso(30) }, jordan.cookie);
  // the acceptance's date passes: the next read's sweep makes the risk Expired
  const row = (api.d.ws as MemoryWsStore).rows.get(`${api.company}\u0000risk\u0000RK-01`)!;
  (row.data as { acceptance: { until: string } }).acceptance.until = iso(-2);

  const s = await as(browser, api, casey.cookie, "/ws/risk");
  await s.page.getByRole("tab", { name: "Register" }).click();
  const line = s.page.getByRole("row", { name: /RK-01 Shadow IT tools/ });
  await expect(line.getByRole("cell", { name: "Expired", exact: true })).toBeVisible({ timeout: 30_000 });
  await line.getByRole("cell", { name: "RK-01", exact: true }).click();

  await expect(s.page.getByTestId("risk-acceptance-expired")).toContainText(`This acceptance expired on ${iso(-2)}`, { timeout: 30_000 });
  await expect(s.page.getByText("Was accepted by")).toBeVisible();
  await expect(s.page.getByText("Jordan Avery, Company Admin").first()).toBeVisible();
  // phase 4d: the risk was approved before it was accepted, so there is nothing to submit (the hint for a Draft Expired risk is covered by
  // the unit tests, lowBatch5a.test.ts, with the older rules)
  await expect(s.page.getByRole("button", { name: "Submit for approval" })).toHaveCount(0);
  await expect(s.page.getByRole("button", { name: "Reopen risk" })).toBeVisible();
  const auth = s.page.locator("#rk-acc-auth");
  await expect(auth).toContainText("Accepted by"); await expect(auth).toContainText("Casey Morgan, Company Admin");
  await expect(auth).toContainText("This rating requires"); await expect(auth).toContainText("Department head");
  await expect(auth.locator("select")).toHaveCount(0); await expect(s.page.getByText("Accepting authority")).toHaveCount(0); // no free choice of a ladder title

  await s.page.locator("#rk-acc-until").fill(iso(90));
  await s.page.locator("#rk-acc-why").fill(WHY);
  await s.page.getByRole("button", { name: "Record acceptance" }).click();
  await expect(s.page.getByTestId("risk-acceptance-expired")).toHaveCount(0, { timeout: 30_000 });
  await expect(s.page.getByText("Casey Morgan, Company Admin").first()).toBeVisible();
  const risk = ((await api.call("GET", "ws/data/risk", {}, casey.cookie)).body as { risks: { id: string; status: string; acceptance: Record<string, unknown>; invalidatedAcceptance?: { invalidatedReason: string } }[] }).risks.find((x) => x.id === "RK-01")!;
  expect(risk.status).toBe("Accepted");
  expect(risk.acceptance).toMatchObject({ by: "Casey Morgan, Company Admin", recordedRole: "Company Admin", required: "Department head", until: iso(90) });
  expect(risk.invalidatedAcceptance?.invalidatedReason).toBe(`expired on ${iso(-2)}; accepted again`);
  expect(s.errors).toEqual([]); await s.close();
});

test("GAP-031: Add risk does not offer the treatment Accept", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  await api.member("owen@northwind.example", "owner", "Owen Hart");
  const s = await as(browser, api, jordan.cookie, "/ws/risk");
  await s.page.getByRole("button", { name: "Add risk" }).click();
  const dlg = s.page.getByRole("dialog", { name: "Add risk" });
  await expect(dlg.getByText("To accept a risk, add it and then record its acceptance on its page.")).toBeVisible({ timeout: 30_000 });
  await dlg.locator("#rk-treat").click();
  const treats = (await s.page.getByRole("listbox").getByRole("option").allTextContents()).map((x) => x.trim());
  expect(treats.length).toBeGreaterThan(0); expect(treats).not.toContain("Accept");
  expect(s.errors).toEqual([]); await s.close();
});
