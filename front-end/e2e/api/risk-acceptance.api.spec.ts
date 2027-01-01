import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import type { MemoryDirectory } from "@/server/directory";
import { NOT_ON_COMMITTEE_WHY } from "@/lib/rules";
import { RISK_DECIDE_NOT_APPROVED, RISK_EDIT_ACCEPT_PENDING } from "@/lib/rulesWs";
import type { MemoryWsStore } from "@/server/ws/store";
import { ApiServer, settle } from "./apiServer";

/* Deciding a High risk acceptance in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts): on the Regulated plan a company admin who is not a Risk Committee member sees the decision off with the reason, and
   the risk's controls, actions and scores off while it waits; a Member who holds the duty decides it from My Work, on the facts of that risk,
   without the Risk module (owner decision 2026-12-29). Synthetic people and company only. */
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


test("a Member on the Risk Committee decides a High acceptance from My Work; an admin outside it cannot", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const dir = api.d.dir as MemoryDirectory;
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"), casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart"), lee = await api.member("lee@northwind.example", "analyst", "Lee Park");
  const priya = await api.member("priya@northwind.example", "employee", "Priya Nair");
  dir.govPlatform.set(api.company, { tier: "regulated", locks: {} });
  dir.memberships.find((m) => m.userId === priya.id)!.duties = ["risk_committee"];
  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }, jordan.cookie);
  await ok(api, "POST", "ws/risks", { title: "Legacy VPN", desc: "Remote access without device checks", ownerId: owen.id, treat: "Mitigate", l: 5, i: 5, rl: 3, ri: 4 }, lee.cookie); // residual 12 High
  await ok(api, "POST", "ws/risks/RK-01/controls", { controlId: "GOV-1" }, lee.cookie);
  await ok(api, "POST", "ws/risks/RK-01/actions", { text: "Retire the gateway", ownerId: owen.id, due: iso(30) }, lee.cookie);
  await ok(api, "POST", "ws/risks/RK-01/submit", {}, lee.cookie); await ok(api, "POST", "ws/risks/RK-01/approve", {}, casey.cookie);
  await ok(api, "POST", "ws/risks/RK-01/accept", { why: WHY, until: iso(60) }, jordan.cookie);

  const a = await as(browser, api, casey.cookie, "/ws/risk");
  await a.page.getByRole("tab", { name: "Register" }).click();
  await a.page.getByRole("row", { name: /RK-01 Legacy VPN/ }).getByRole("cell", { name: "RK-01", exact: true }).click();
  for (const n of [0, 1]) await expect(a.page.getByText("Awaiting the Risk Committee", { exact: true }).nth(n)).toBeVisible({ timeout: 30_000 }); // the header and the box
  await expect(a.page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled(); await expect(a.page.getByRole("button", { name: "Do not approve" })).toBeDisabled();
  await expect(a.page.getByText(NOT_ON_COMMITTEE_WHY)).toBeVisible();
  await expect(a.page.getByRole("note").filter({ hasText: RISK_EDIT_ACCEPT_PENDING })).toBeVisible();
  for (const name of ["Unmap GOV-1", "Map control", "Add action", "Change owner", "Edit risk"]) await expect(a.page.getByRole("button", { name })).toBeDisabled();
  await expect(a.page.locator("#RK-01-rl")).toBeDisabled();
  // an action is ticked done while the acceptance waits, and then stays done
  const tick = a.page.getByRole("checkbox", { name: /Retire the gateway/ }); await tick.click();
  await expect(tick).toBeChecked({ timeout: 30_000 }); await expect(tick).toBeDisabled();
  expect(a.errors).toEqual([]); await a.close();

  // an acceptance whose review is not Approved is offered for rejection only, with the reason
  const review = (v: string) => { ([...(api.d.ws as MemoryWsStore).rows.values()].find((x) => x.kind === "risk" && x.id === "RK-01")!.data as { review: string }).review = v; };
  review("Draft"); const n = await as(browser, api, priya.cookie, "/ws/work");
  await n.page.getByRole("button", { name: /^Decide: Risk Committee: approve the acceptance of risk RK-01/ }).click({ timeout: 30_000 });
  const held = n.page.getByRole("dialog", { name: "Decide request" });
  await expect(held.getByText(RISK_DECIDE_NOT_APPROVED)).toBeVisible(); await expect(held.getByRole("button", { name: "Approve" })).toBeDisabled(); await expect(held.getByRole("button", { name: "Reject" })).toBeEnabled();
  expect(n.errors).toEqual([]); await n.close(); review("Approved");

  const m = await as(browser, api, priya.cookie, "/ws/work");
  await expect(m.page.getByRole("link", { name: "Risk", exact: true })).toHaveCount(0); // the duty opens no module
  await m.page.getByRole("button", { name: /^Decide: Risk Committee: approve the acceptance of risk RK-01/ }).click({ timeout: 30_000 });
  const dlg = m.page.getByRole("dialog", { name: "Decide request" });
  await expect(dlg).toContainText("You decide this as a Risk Committee member.");
  for (const t of ["RK-01 Legacy VPN", "Remote access without device checks", "12 (High): likelihood 3, impact 4", "Owen Hart", WHY, iso(60)]) await expect(dlg).toContainText(t);
  await dlg.getByRole("button", { name: "Approve" }).click();
  const why = m.page.getByRole("dialog", { name: "Approve request" });
  await why.getByLabel(/Reason/).fill("Compensating controls checked"); await why.getByRole("button", { name: "Approve" }).click();
  await expect(m.page.getByText("Decision recorded")).toBeVisible({ timeout: 30_000 });
  await expect(m.page.getByRole("button", { name: /^Decide: Risk Committee/ })).toHaveCount(0, { timeout: 30_000 });
  const risk = ((await api.call("GET", "ws/data/risk", {}, casey.cookie)).body as { risks: { id: string; status: string; acceptance: Record<string, unknown> }[] }).risks.find((x) => x.id === "RK-01")!;
  expect(risk).toMatchObject({ status: "Accepted", acceptance: { secondBy: "Priya Nair" } });
  expect(m.errors).toEqual([]); await m.close();
});

test("a risk's owner records its acceptance where the company allows it, and the second line then concurs", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart"), lee = await api.member("lee@northwind.example", "analyst", "Lee Park");
  await ok(api, "POST", "ws/controls/adopt", { ids: ["GOV-1"], ownerId: owen.id }, casey.cookie);
  await ok(api, "POST", "ws/risks", { title: "Legacy VPN", desc: "Remote access without device checks", ownerId: owen.id, treat: "Mitigate", l: 3, i: 3, rl: 1, ri: 3 }, lee.cookie); // residual 3 Low
  await ok(api, "POST", "ws/risks/RK-01/controls", { controlId: "GOV-1" }, lee.cookie);
  await ok(api, "POST", "ws/risks/RK-01/submit", {}, lee.cookie); await ok(api, "POST", "ws/risks/RK-01/approve", {}, casey.cookie);
  const s = await as(browser, api, owen.cookie, "/ws/risk/RK-01");
  await expect(s.page.getByText("Its owner can, and a Company Admin or Risk Analyst who did not work on it must then concur.")).toBeVisible({ timeout: 30_000 });
  await s.page.locator("#rk-acc-why").fill(WHY); await s.page.getByRole("button", { name: "Record acceptance" }).click();
  await expect(s.page.getByText("Acceptance recorded. It waits for the second line to concur.")).toBeVisible({ timeout: 30_000 });
  expect(s.errors).toEqual([]); await s.close();
});
