import { expect, test } from "@playwright/test";
import { gotoModule, heading, nextPush, openAs } from "./helpers";

/* Hotfix (v0.4.12 deploy): a tab opened before a release keeps the previous version's code, and asks for module files the new deployment no
   longer has. Each module is its own file (features/registry.ts), so the next module opened failed with "This page didn't load", and Retry asked
   for the same missing file again. Now the page reloads itself once (the new version's files) and opens the module; if it already reloaded a
   moment ago it says the app was updated and its button reloads. Simulated here by answering 404 for every script file until the next full load. */
test.describe("a module file replaced by a release", () => {
  test("the page reloads itself once and opens the module", async ({ browser }, info) => {
    const s = await openAs(browser, info, "admin"); const { page } = s;
    await gotoModule(page, "/ws/work");
    let stale = true; let missing = 0;
    await page.route("**/_next/static/chunks/**", (r) => { if (!stale) return r.continue(); missing++; return r.fulfill({ status: 404, contentType: "text/plain", body: "Not found" }); });
    page.on("request", (q) => { if (q.isNavigationRequest() && q.frame() === page.mainFrame()) stale = false; }); // a full load gets the new deployment's files
    await nextPush(page, "/ws/frameworks");
    await expect(heading(page)).toHaveText("Frameworks", { timeout: 20_000 });
    expect(missing).toBeGreaterThan(0);
    await expect(page.getByText(/This page didn.t load/)).toHaveCount(0);
    await s.close();
  });

  test("a second failure right after that reload says the app was updated; its button reloads", async ({ browser }, info) => {
    const s = await openAs(browser, info, "admin"); const { page } = s;
    await gotoModule(page, "/ws/work");
    await page.evaluate(() => sessionStorage.setItem("selvara.reloadedForUpdate", String(Date.now()))); // it reloaded for an update a moment ago
    let stale = true;
    await page.route("**/_next/static/chunks/**", (r) => (stale ? r.fulfill({ status: 404, contentType: "text/plain", body: "Not found" }) : r.continue()));
    await nextPush(page, "/ws/frameworks");
    const box = page.getByTestId("page-updated");
    await expect(box).toBeVisible();
    await expect(box).toContainText("Selvara has been updated");
    await expect(box).toHaveAttribute("role", "alert");
    stale = false;
    await Promise.all([page.waitForEvent("load"), box.getByRole("button", { name: "Reload" }).click()]);
    await expect(heading(page)).toHaveText("Frameworks");
    await s.close();
  });
});
