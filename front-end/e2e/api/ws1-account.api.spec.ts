import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, PW, settle } from "./apiServer";

/* WS1 in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins (apiServer.ts): My
   Work has Tasks and Policies only; the avatar menu opens Your account and its sections render from the server; old addresses open the right
   section; delegating asks for a step-up (password and authenticator code) and the server refuses without one; the outgoing-delegation banner
   ends a delegation with a step-up; the delegate's banner says whose approvals and until when. Synthetic people and company only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const DEV_ONLY = /_clientMiddlewareManifest/;
/** A full load in a fresh browser goes through the sign-in page (the server confirms the session) to the role's start page; then the app's
 *  own navigation opens `to`, as a click does. */
async function start(page: Page, to: string) {
  await page.goto("/ws/work");
  await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await push(page, to);
}
async function company(api: ApiServer) {
  const admin = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owner = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  return { admin, owner, casey };
}
function watch(page: Page) {
  const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text()) && !/status of 403/.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}
/** The "Confirm it's you" prompt in production: the password and a fresh authenticator code. */
async function confirmItsYou(page: Page, api: ApiServer, email: string, button: RegExp) {
  const dlg = page.getByRole("dialog", { name: "Confirm it's you" });
  await expect(dlg).toBeVisible();
  await expect(dlg.locator(".demo-code-value")).toHaveCount(0); // production never shows a code
  await dlg.getByLabel("Password").fill(PW);
  await dlg.getByLabel("Authentication code").fill(await api.code(email));
  await dlg.getByRole("button", { name: button }).click();
  await expect(dlg).toHaveCount(0, { timeout: 15_000 });
}

test("My Work has Tasks and Policies only; Your account opens from the avatar menu; old addresses open the right section", async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const { admin } = await company(api);
  await api.serve(page, admin.cookie); const errors = watch(page);
  await start(page, "/ws/work");
  await expect(page.getByRole("tablist", { name: "My Work sections" }).getByRole("tab")).toHaveText(["Tasks", "Policies"], { timeout: 60_000 });
  await expect(page.getByTestId("my-tasks").getByRole("link", { name: "Away? Delegate your approvals" })).toBeVisible();
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("menuitem", { name: "Your account" }).click();
  await expect(page).toHaveURL(/\/auth\/profile$/);
  await expect(page.getByRole("region", { name: "Your profile" })).toContainText("jordan@northwind.example");
  await push(page, "/auth/security");
  await expect(page.getByRole("region", { name: "Two-step verification" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Active sessions" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Session rules" })).toContainText("Sessions end after 15 minutes without activity for admin roles");
  for (const [from, to] of [["/ws/work?tab=security", /\/auth\/security$/], ["/ws/work?tab=delegation", /\/auth\/delegation$/], ["/ws/work/security", /\/auth\/security$/], ["/auth", /\/auth\/security$/]] as const) {
    await push(page, from);
    await expect(page, from).toHaveURL(to);
  }
  await expect(page.getByRole("region", { name: "Delegate your approvals" })).toHaveCount(0); // on Security now
  expect(api.failures).toEqual([]); expect(errors).toEqual([]);
});

test("delegating needs a step-up (refused without); the banners show it; End delegation works with a step-up", async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const { admin, owner, casey } = await company(api);
  // without a step-up the server refuses, whatever the screen does
  const bare = await api.call("POST", "ws/delegations", { toId: casey.id, days: 3, reason: "Annual leave week" }, admin.cookie);
  expect(bare.status).toBe(403); expect((bare.body as { code: string }).code).toBe("STEP_UP_REQUIRED");
  await api.serve(page, admin.cookie); const errors = watch(page);
  await start(page, "/auth/delegation");
  const card = page.getByRole("region", { name: "Delegate your approvals" });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.getByLabel("Delegate to").selectOption("Casey Morgan");
  await card.getByLabel("For").selectOption("3");
  await card.getByLabel(/^Reason/).fill("Away on leave until Thursday");
  await card.getByRole("button", { name: "Delegate my approvals" }).click();
  await confirmItsYou(page, api, "jordan@northwind.example", /^Confirm and delegate$/);
  await expect(card).toContainText("Delegated to Casey Morgan");
  expect(api.store.notices.some((n) => /Jordan Avery delegated their approvals to you until/.test(n.text))).toBe(true); // the delegate is told
  expect(api.store.notices.some((n) => /delegated their approvals to Casey Morgan until/.test(n.text))).toBe(true); // and the other admins and owners
  // the outgoing banner on every page, and End delegation with a step-up
  await push(page, "/ws/work");
  const out = page.getByTestId("delegation-banner-out");
  await expect(out).toContainText("Your approvals are delegated to Casey Morgan until");
  await out.getByRole("button", { name: "End delegation" }).click();
  await confirmItsYou(page, api, "jordan@northwind.example", /^Confirm and end$/);
  await expect(page.getByTestId("delegation-banner-out")).toHaveCount(0);
  expect(api.store.auditLog.filter((e) => e.action === "delegation.revoked")).toHaveLength(1);
  expect(api.store.auditLog.filter((e) => e.action === "auth.step_up.confirmed").map((e) => e.target.split(":").slice(0, 2).join(":"))).toEqual(["delegation:create", "delegation:end"]);

  // the delegate's banner: Owen hands his approvals to Jordan (through the API, with his own step-up)
  const su = await api.call("POST", "me/step-up", { purpose: "delegation:create", method: "totp", password: PW, code: await api.code("owen@northwind.example") }, owner.cookie);
  expect((await api.call("POST", "ws/delegations", { toId: admin.id, days: 2, reason: "Conference all week", stepUp: (su.body as { token: string }).token }, owner.cookie)).status).toBe(200);
  await start(page, "/ws/work");
  const covering = page.getByTestId("delegation-banner-in");
  await expect(covering).toContainText("You are covering Owen Hart's approvals until", { timeout: 60_000 });
  expect(api.failures.filter((f) => f.status >= 500)).toEqual([]); expect(errors).toEqual([]);
});
