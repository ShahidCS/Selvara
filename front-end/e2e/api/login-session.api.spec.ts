import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { landingPath } from "@/lib/rbac";
import { ApiServer } from "./apiServer";

/* The sign-in page in the production screens (NEXT_PUBLIC_API_MODE=http), against the real server code over the in-memory stand-ins
   (apiServer.ts). /login is outside the app shell, whose session check never runs there, so the page asks the server itself when it is
   loaded: a browser whose session the server accepts goes on to its start page, one without a session stays on the form. Before, a full load
   of /login in a signed-in browser (a bookmark, a reload, or a full reload by `next dev` while a route first compiles) stayed on the empty form
   for good, which is how settle() timed out on /login now and then. Synthetic people and company only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const sessionCheck = (page: Page, status: number) => page.waitForResponse((r) => new URL(r.url()).pathname === "/api/auth/session" && r.status() === status, { timeout: 60_000 });
const onLogin = (u: URL) => u.pathname === "/login";

async function signedIn(browser: import("@playwright/test").Browser, baseURL: string) {
  const api = new ApiServer(baseURL); const erin = await api.member("erin@northwind.example", "employee", "Erin Test");
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, erin.cookie);
  return { page, errors, start: landingPath("employee", "ws", true), close: () => ctx.close() };
}
async function landsOn(page: Page, start: string) {
  await page.waitForURL((u) => u.pathname === start, { timeout: 60_000 });
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
}

test("a signed-in browser that opens /login with a full load goes on to its start page", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const s = await signedIn(browser, baseURL!);
  // a fresh browser: nothing stored says it is signed in, only the session cookie the server knows
  const checked = sessionCheck(s.page, 200);
  await s.page.goto("/login");
  await checked;
  await landsOn(s.page, s.start);
  // the same browser, which now remembers being signed in: what it remembers is not trusted, the server is asked again
  const again = sessionCheck(s.page, 200);
  await s.page.goto("/login");
  await again;
  await landsOn(s.page, s.start);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("while the shell's check has not answered, nobody is sent to /login; a reload in that time still ends on the start page", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const s = await signedIn(browser, baseURL!);
  // A fresh browser opens a workspace page and the shell's session check is held. The shell used to send the browser to /login at once, on
  // the remembered "signed out"; when the server's answer then arrived before /login had loaded, that page discarded it and the person was
  // left on the form (which is how settle() timed out on /login now and then). The shell now waits for the answer, so the browser stays
  // where it is. The page is then loaded again (under `next dev`, a full reload while a route first compiles) and the answers are released.
  const held: (() => void)[] = []; let holding = true;
  await s.page.route("**/api/auth/session", async (route) => {
    if (holding) await new Promise<void>((r) => held.push(r));
    await route.fallback().catch(() => undefined); // the held request belonged to the page before the reload
  });
  await s.page.goto("/ws/work");
  await s.page.waitForTimeout(2_000); // the redirect to /login used to land well within this
  expect(onLogin(new URL(s.page.url()))).toBe(false);
  holding = false;
  await s.page.reload();
  held.forEach((r) => r());
  await landsOn(s.page, s.start);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("a browser with no session that opens /login stays on the form", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await new ApiServer(baseURL!).serve(page, "");
  const checked = sessionCheck(page, 401);
  await page.goto("/login");
  await checked; // the server says there is no session
  await expect(page.getByLabel("Work email")).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1_000);
  expect(onLogin(new URL(page.url()))).toBe(true);
  await expect(page.getByText(/Sign in to continue/)).toHaveCount(0); // never signed in: no session ended, so no reason is given
  await ctx.close();
});
