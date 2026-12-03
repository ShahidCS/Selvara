import { test, expect } from "@playwright/test";
import { DEMO_PASS, demoEmail, demoSecondStep, gotoModule, heading, nextPush, openAs } from "./helpers";

/* WS1: Account security and Delegation moved out of My Work into Settings › Your account (Profile, Security, Out of office & delegation);
   the avatar menu's "Your account" opens it; old addresses open the right section; My Work has Tasks and Policies only, with a link for
   people who can delegate; the sign-in page after a session ends says why in one short sentence (the rules are under Security). */

test("My Work has only Tasks and Policies; people who can delegate get the link next to their tasks", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/work");
  await expect(p.getByRole("tablist", { name: "My Work sections" }).getByRole("tab")).toHaveText(["Tasks", "Policies"]);
  await expect(p.getByRole("tab", { name: /Account security|Delegation/ })).toHaveCount(0);
  const link = p.getByTestId("my-tasks").getByRole("link", { name: "Away? Delegate your approvals" });
  await link.click();
  await expect(p).toHaveURL(/\/auth\/delegation$/);
  await expect(p.getByRole("heading", { level: 1 })).toHaveText("Out of office & delegation");
  expect(s.errors).toEqual([]);
  await s.close();
});

test("the avatar menu opens Your account; its sections render in the Settings menu", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "owner"); const p = s.page;
  await gotoModule(p, "/ws/overview");
  await p.getByRole("button", { name: /^Account:/ }).click();
  await expect(p.getByRole("menuitem", { name: /Sign-in & security/ })).toHaveCount(0);
  await p.getByRole("menuitem", { name: "Your account" }).click();
  await expect(p).toHaveURL(/\/auth\/profile$/);
  const menu = p.getByRole("navigation", { name: "Settings" });
  await expect(menu.getByRole("link", { name: "Profile" })).toHaveAttribute("aria-current", "page");
  await expect(p.getByRole("heading", { level: 1 })).toHaveText("Profile");
  await expect(p.getByRole("region", { name: "Your profile" })).toContainText("Owen Hart");
  await expect(p.getByRole("region", { name: "Time zone" })).toBeVisible();
  await expect(p.getByRole("region", { name: "Guided tours" })).toBeVisible();

  await menu.getByRole("link", { name: "Security", exact: true }).click();
  await expect(p).toHaveURL(/\/auth\/security$/);
  await expect(p.getByRole("region", { name: "Two-step verification" })).toBeVisible();
  await expect(p.getByRole("region", { name: "Active sessions" })).toBeVisible();
  await expect(p.getByRole("region", { name: "Security activity" })).toBeVisible();
  await expect(p.getByRole("region", { name: "Session rules" })).toContainText("Sessions end after 15 minutes without activity for admin roles, 30 minutes for other roles, and after 12 hours at most.");
  await expect(p.locator("nav.crumbs")).toContainText("Your account");
  await expect(p.locator("nav.crumbs")).toContainText("Security");
  await expect(p).toHaveTitle("Security – Your account – Selvara");

  await menu.getByRole("link", { name: "Out of office & delegation" }).click();
  await expect(p).toHaveURL(/\/auth\/delegation$/);
  await expect(p.getByRole("region", { name: "Delegate your approvals" })).toBeVisible();
  await expect(p.getByRole("region", { name: "Delegated to you" })).toBeVisible();
  expect(s.errors).toEqual([]);
  await s.close();
});

test("old addresses open the right section", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  for (const [from, to] of [
    ["/ws/work?tab=security", /\/auth\/security$/], ["/ws/work/security", /\/auth\/security$/],
    ["/ws/work?tab=delegation", /\/auth\/delegation$/], ["/ws/work/delegation", /\/auth\/delegation$/],
    ["/auth", /\/auth\/security$/], ["/auth#tours", /\/auth\/profile#tours$/], ["/auth/profile", /\/auth\/profile$/], ["/auth/delegation", /\/auth\/delegation$/], ["/ws/me", /\/ws\/work\?tab=policies$/], ["/ws/me#security", /\/auth\/security$/],
  ] as const) {
    await p.goto(from);
    await expect(p, from).toHaveURL(to);
    await expect(p.locator("main#content h1").first()).toBeVisible();
  }
  // a full load of a section's own address stays on it (the router knows the address only once it is ready)
  for (const [path, title] of [["/auth/profile", "Profile"], ["/auth/security", "Security"], ["/auth/delegation", "Out of office & delegation"]] as const) {
    await p.goto(path);
    await expect(p.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(p).toHaveURL(new RegExp(`${path}$`));
  }
  // a client-side link to the old tab too
  await nextPush(p, "/ws/work?tab=security");
  await expect(p).toHaveURL(/\/auth\/security$/);
  await expect(p.getByRole("region", { name: "Two-step verification" })).toBeVisible();
  expect(s.errors).toEqual([]);
  await s.close();
});

test("after a session ends, the sign-in page says why in one short sentence; the rules are under Security", async ({ browser }, ti) => {
  const ctx = await browser.newContext({ baseURL: ti.project.use.baseURL });
  const p = await ctx.newPage();
  await p.clock.install();
  await p.goto("/login");
  await p.getByLabel("Work email").fill(demoEmail("Jordan Avery"));
  await p.getByLabel("Password", { exact: true }).fill(DEMO_PASS);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await demoSecondStep(p);
  await p.waitForURL(/\/ws\//);
  await p.clock.fastForward("01:01:00"); // past the demo account's 1-hour limit: the next check ends the session
  await p.waitForURL(/\/login$/, { timeout: 30_000 });
  const why = p.getByRole("status").filter({ hasText: "Sign in to continue." });
  await expect(why).toHaveText("Your demo session reached its 1-hour limit. Sign in to continue.");
  await expect(p.getByText(/minutes without activity/)).toHaveCount(0);
  // the generic case: the server no longer accepts the session (production's reason, kept in this tab)
  await p.evaluate(() => sessionStorage.setItem("selvara.resume", JSON.stringify({ path: "/ws/overview", who: "x|admin", at: Date.now(), why: "ended" })));
  await p.reload();
  await expect(p.getByRole("status").filter({ hasText: "Sign in to continue." })).toHaveText("Your session ended. Sign in to continue.");
  await ctx.close();
});

/* The session can already have ended when the workspace frame mounts: a workspace page reloaded after the limit, or the workspace opened again
   from a page outside it (the sign-in page, the vendor portal, the Trust Center). The frame's first check ended the session without keeping why,
   so the sign-in page said nothing; only the 30-second check kept it. The test above jumps the clock as soon as the address changes, so it
   failed whenever the jump came before the frame had mounted. These two put the frame's first check on an ended session every time. */
async function signInDemo(p: import("@playwright/test").Page) {
  await p.clock.install();
  await p.goto("/login");
  await p.getByLabel("Work email").fill(demoEmail("Jordan Avery"));
  await p.getByLabel("Password", { exact: true }).fill(DEMO_PASS);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await demoSecondStep(p);
  await p.waitForURL(/\/ws\//);
  await expect(heading(p)).not.toHaveText("Sign in");
}
/** Past the demo account's 1-hour limit without running any timer: only the frame's first check can see it. */
const pastDemoLimit = async (p: import("@playwright/test").Page) => p.clock.setSystemTime((await p.evaluate(() => Date.now())) + 61 * 60_000);
const demoLimitWhy = "Your demo session reached its 1-hour limit. Sign in to continue.";

test("a workspace page reloaded after the session's limit: the sign-in page says why", async ({ browser }, ti) => {
  const ctx = await browser.newContext({ baseURL: ti.project.use.baseURL });
  const p = await ctx.newPage();
  await signInDemo(p);
  await pastDemoLimit(p);
  await p.reload();
  await p.waitForURL(/\/login$/, { timeout: 30_000 });
  await expect(p.getByRole("status").filter({ hasText: "Sign in to continue." })).toHaveText(demoLimitWhy);
  await ctx.close();
});

test("the workspace opened again after the session ended, without a reload: the sign-in page says why", async ({ browser }, ti) => {
  const ctx = await browser.newContext({ baseURL: ti.project.use.baseURL });
  const p = await ctx.newPage();
  await signInDemo(p);
  await nextPush(p, "/trust/demo"); // a page outside the workspace (the public Trust Center): the frame and its checks are not on it
  await expect(p.getByText("Public Trust Center")).toBeVisible();
  await pastDemoLimit(p);
  await nextPush(p, "/ws/overview"); // the frame mounts with the person still signed in, on a session that has ended
  await p.waitForURL(/\/login$/, { timeout: 30_000 });
  await expect(p.getByRole("status").filter({ hasText: "Sign in to continue." })).toHaveText(demoLimitWhy);
  await ctx.close();
});
