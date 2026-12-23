import { expect, test, type Page } from "@playwright/test";
import { ApiServer } from "./apiServer";

/* A signed-in person who loads a workspace page in a browser that remembers nothing (no stored state, a valid session cookie) must reach the
   workspace. The frame used to send them to the sign-in page on the remembered "signed out" while the server's answer was on its way; if the
   answer arrived before the sign-in page had loaded, that page's demonstration-only session check discarded it and nothing asked again, so
   the person was left on the sign-in form. It showed as a test that passed only on retry about three runs in ten. */
const visits = (page: Page) => page.evaluate(() => (window as unknown as { __nav: string[] }).__nav);
async function record(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __nav: string[] }; w.__nav = [];
    for (const m of ["pushState", "replaceState"] as const) { const o = history[m].bind(history); history[m] = (a: unknown, b: string, u?: string | URL | null) => { w.__nav.push(String(u)); return o(a, b, u); }; }
  });
}

test("a signed-in person loading a workspace page is never sent to the sign-in page, however late that page's code arrives", async ({ browser, baseURL }) => {
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await record(page);
  // the sign-in page's code arrives late, so the server's answer about the session is in before that page could load: the order that failed
  await page.route(/\/_next\/static\/.*login/, async (route) => { await new Promise((r) => setTimeout(r, 1_500)); await route.continue(); });
  await api.serve(page, jordan.cookie);
  await page.goto("/ws/work");
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(2_500); // longer than the delay: a redirect to the sign-in page would have landed by now
  expect(new URL(page.url()).pathname).not.toMatch(/^\/login/);
  expect((await visits(page)).filter((u) => u.startsWith("/login"))).toEqual([]);
  await ctx.close();
});

test("a visitor with no session is still sent to the sign-in page, once the server has said so", async ({ browser, baseURL }) => {
  const api = new ApiServer(baseURL!);
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await api.serve(page, "");
  await page.goto("/ws/work");
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await ctx.close();
});

test("the sign-in page opened directly with a valid session goes on to the workspace", async ({ browser, baseURL }) => {
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await api.serve(page, jordan.cookie);
  await page.goto("/login");
  await expect(page).toHaveURL(/\/ws\//, { timeout: 30_000 });
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 30_000 });
  await ctx.close();
});
