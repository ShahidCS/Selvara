import { enterEmail } from "../helpers";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { ApiServer, PW, settle } from "./apiServer";
import { still } from "../still";

/* Low findings, batch 4a (GAP-076, owner's decision "Either one"), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real
   server code over the in-memory stand-ins (apiServer.ts), through the browser's real WebAuthn API: Chromium's virtual authenticator (DevTools
   protocol) stands in for a phone or security key. A company member adds a passkey on Your account (the card says it is optional and that the
   authenticator app stays the fallback), signs out, and at the next sign-in uses the passkey instead of the code. Synthetic people only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const axe = async (p: Page) => {
  await still(p); const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id} x${v.nodes.length}`);
};

test("GAP-076: a member adds a passkey on Your account and signs in with it instead of the code", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const erin = await api.member("erin@northwind.example", "employee", "Erin Test");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await api.serve(page, erin.cookie);
  await page.goto("/ws/work"); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await push(page, "/auth/security");

  // Your account: the passkeys card is there for a member, optional, with the app as the fallback
  const card = page.getByRole("region", { name: "Passkeys" });
  await expect(card).toContainText("Optional. At sign-in you can use a passkey instead of your authenticator code", { timeout: 60_000 });
  await expect(card).toContainText("No passkey yet");
  await expect(card).not.toContainText("Required for your role");
  await card.getByRole("button", { name: "Add a passkey" }).click();
  const dlg = page.getByRole("dialog", { name: "Add a passkey" });
  await expect(dlg).toBeVisible();
  // the browser does not know the password was confirmed at sign-in, so the dialog asks for it (the server checks it within 5 minutes)
  await expect(dlg.getByText("Confirm your password to continue.")).toBeVisible();
  await dlg.getByRole("textbox", { name: "Password", exact: true }).fill(PW); await dlg.getByRole("button", { name: "Confirm", exact: true }).click();
  await dlg.getByRole("textbox", { name: "Name for the new passkey (optional)" }).fill("Work laptop"); await dlg.getByRole("button", { name: "Add a passkey" }).click();
  await expect(dlg).toHaveCount(0, { timeout: 15_000 });
  await expect(card.getByRole("listitem")).toHaveCount(1);
  await expect(card.getByRole("button", { name: /^Remove passkey: Work laptop, added \d/ })).toBeEnabled(); // not required: the app stays
  expect((await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials.length).toBe(1);
  expect(api.store.auditLog.filter((x) => x.action === "auth.passkey.added").map((x) => x.actorId)).toEqual([erin.id]);

  // the next sign-in: the code step offers the passkey instead
  await page.getByRole("button", { name: /^Account:/ }).click(); await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/, { timeout: 30_000 });
  await enterEmail(page, "erin@northwind.example"); await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Enter the 6-digit code from your authenticator app, or use your passkey.")).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.getByRole("button", { name: "Use a passkey instead" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  const creds = (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
  expect(creds[0].signCount).toBeGreaterThan(0);
  expect(api.store.auditLog.filter((x) => x.action === "auth.signed_in" && x.actorId === erin.id).map((x) => x.target.split(" · ")[0]))
    .toEqual(["Signed in with a newly added authenticator app", "Signed in with a passkey"]);
  expect(api.failures).toEqual([]);
  expect(errors).toEqual([]);
  await ctx.close();
});
