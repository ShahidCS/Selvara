import { test, expect, type Page } from "@playwright/test";
import { gotoModule, openAs } from "./helpers";

/* Guided tours: a module's tour starts by itself at the first visit (default), moves with Next / Back, ends with Skip or Done and then
   stays away; "Take the tour" plays it again; Your account › Profile sets the frequency (Off: never by itself). Tours do not start under
   automation unless a test opts in, so the rest of the suite is unaffected. */
const optIn = (p: Page) => p.addInitScript(() => { try { localStorage.setItem("selvara.tours.e2e", "1"); } catch { /* ignore */ } });
const bubble = (p: Page) => p.getByRole("dialog").filter({ has: p.getByRole("button", { name: "Skip tour" }) });

test("a module's tour starts at the first visit, steps forward and back, and stays away once skipped", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page; await optIn(p);
  await gotoModule(p, "/ws/frameworks");
  const b = bubble(p);
  await expect(b).toBeVisible();
  await expect(b).toContainText(/1 \/ \d+/);
  await b.getByRole("button", { name: /Next/ }).click();
  await expect(b).toContainText("2 /");
  await b.getByRole("button", { name: /Back/ }).click();
  await expect(b).toContainText("1 /");
  await b.getByRole("button", { name: "Skip tour" }).click();
  await expect(b).toBeHidden();
  await p.reload(); await expect(p.locator("main#content h1").first()).toBeVisible();
  await p.waitForTimeout(1200);
  await expect(bubble(p)).toBeHidden(); // first visit only: seen
  await p.getByRole("button", { name: "Help", exact: true }).click(); await p.getByRole("menuitem", { name: "Take the tour of this page" }).click();
  await expect(bubble(p)).toBeVisible();
  await p.keyboard.press("Escape");
  await expect(bubble(p)).toBeHidden();
  expect(s.errors).toEqual([]);
  await s.close();
});

test("the ring and bubble follow their element when the sidebar collapses or expands", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin", { width: 1280, height: 800 }); const p = s.page;
  await gotoModule(p, "/ws/overview");
  await p.getByRole("button", { name: "Help", exact: true }).click(); await p.getByRole("menuitem", { name: "Take the tour of this page" }).click();
  const b = bubble(p); await expect(b).toBeVisible();
  await b.getByRole("button", { name: /Next/ }).click(); await b.getByRole("button", { name: /Next/ }).click();
  const target = p.locator('[data-tour="overview-panels"]');
  const ringOn = async () => {
    const [r, t] = await Promise.all([p.locator(".tour-ring").boundingBox(), target.boundingBox()]);
    expect(r && t).toBeTruthy();
    expect(Math.abs(r!.x + 4 - t!.x)).toBeLessThan(2); expect(Math.abs(r!.width - 8 - t!.width)).toBeLessThan(2);
  };
  await ringOn();
  for (const name of ["Collapse sidebar", "Expand sidebar"]) {
    await p.getByRole("button", { name }).click();
    await expect.poll(async () => { try { await ringOn(); return true; } catch { return false; } }).toBe(true);
    const bb = await b.boundingBox(); expect(bb!.x).toBeGreaterThanOrEqual(0); expect(bb!.x + bb!.width).toBeLessThanOrEqual(1280);
  }
  expect(s.errors).toEqual([]);
  await s.close();
});

test("Off stops tours from starting by themselves; Show all tours again brings them back", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page; await optIn(p);
  await gotoModule(p, "/auth/profile");
  await bubble(p).getByRole("button", { name: "Skip tour" }).click(); // Your account has its own tour, first visit
  const set = p.getByRole("radiogroup", { name: "Start tours" });
  await set.getByRole("radio", { name: "Off" }).click();
  await gotoModule(p, "/ws/controls"); await p.waitForTimeout(1200);
  await expect(bubble(p)).toBeHidden();
  await gotoModule(p, "/auth/profile");
  await set.getByRole("radio", { name: "First visit only" }).click();
  await gotoModule(p, "/ws/controls");
  const b = bubble(p); await expect(b).toBeVisible();
  // finish it with Next until Done
  for (let k = 0; k < 12 && await b.getByRole("button", { name: /Next/ }).isVisible(); k++) await b.getByRole("button", { name: /Next/ }).click();
  await b.getByRole("button", { name: /Done/ }).click();
  await expect(b).toBeHidden();
  await gotoModule(p, "/auth/profile");
  await p.getByRole("button", { name: "Show all tours again" }).click();
  await gotoModule(p, "/ws/controls");
  await expect(bubble(p)).toBeVisible();
  expect(s.errors).toEqual([]);
  await s.close();
});

test("Your account and the Help centre have their own tours, each seen once", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "analyst"); const p = s.page; await optIn(p);
  for (const [path, name] of [["/auth/security", "Your account"], ["/help", "Help centre"]] as const) {
    await gotoModule(p, path);
    const b = bubble(p); await expect(b).toBeVisible(); await expect(b).toContainText(name);
    await b.getByRole("button", { name: "Skip tour" }).click(); await expect(b).toBeHidden();
  }
  await gotoModule(p, "/auth/profile"); await p.waitForTimeout(1200);
  await expect(bubble(p)).toBeHidden(); // one tour for every section of Your account
  expect(s.errors).toEqual([]);
  await s.close();
});

test("a role group with its own tour sees it; another role sees the module's general tour", async ({ browser }, ti) => {
  const a = await openAs(browser, ti, "auditor"); await optIn(a.page);
  await gotoModule(a.page, "/ws/overview");
  const b = bubble(a.page); await expect(b).toBeVisible();
  await expect(b).toContainText("Your engagements"); // the External Auditor's own Overview tour
  await expect(b).toContainText("As an external auditor");
  expect(a.errors).toEqual([]); await a.close();
  const m = await openAs(browser, ti, "admin"); await optIn(m.page);
  await gotoModule(m.page, "/ws/overview");
  const g = bubble(m.page); await expect(g).toBeVisible();
  await expect(g).not.toContainText("As an external auditor");
  expect(m.errors).toEqual([]); await m.close();
});

test("the incidents tour points at every part of the page, for a Process Owner too; a member's My Work tour says where to report one", async ({ browser }, ti) => {
  const play = async (p: Page, path: string) => {
    await gotoModule(p, path); await p.getByRole("button", { name: "Help", exact: true }).click(); await p.getByRole("menuitem", { name: "Take the tour of this page" }).click();
    return bubble(p);
  };
  const s = await openAs(browser, ti, "owner"); const b = await play(s.page, "/ws/incidents"); await expect(b).toContainText("1 / 8"); // a step whose element is missing is skipped, so all eight were found
  for (const title of ["What is waiting", "Find and open an incident", "Record an incident", "From report to closing", "Breach decisions", "Notification rules", "Sending a notice"]) { await b.getByRole("button", { name: /Next/ }).click(); await expect(b).toContainText(title); }
  await b.getByRole("button", { name: /Done/ }).click(); await expect(b).toBeHidden(); expect(s.errors).toEqual([]); await s.close();
  const m = await openAs(browser, ti, "employee"); const w = await play(m.page, "/ws/work"); await expect(w).toBeVisible(); for (let k = 0; k < 12 && !(await w.innerText()).includes("Report an incident"); k++) await w.getByRole("button", { name: /Next/ }).click();
  await expect(w).toContainText("you do not have to be sure"); expect(m.errors).toEqual([]); await m.close();
});

/* Every role-group variant plays to the end as a role of its group, with no page errors. */
const VARIANT_WALKS: [role: string, paths: string[]][] = [
  ["analyst", ["/ws/overview", "/ws/work", "/ws/risk", "/ws/issues", "/ws/controls", "/ws/evidence", "/ws/vendors"]],
  ["employee", ["/ws/overview", "/ws/work", "/ws/policies", "/ws/access", "/ws/questionnaires"]],
  ["auditor", ["/ws/overview", "/ws/audits", "/ws/controls", "/ws/evidence", "/ws/policies", "/ws/frameworks"]],
  ["viewer", ["/ws/trust"]], ["vendor", ["/ws/questionnaires", "/ws/trust"]], ["billing", ["/ws/billingws", "/ws/work"]],
  ["support", ["/admin/customers", "/admin/billing", "/admin/rates", "/admin/mfa", "/admin/adminlog", "/admin/security"]],
];
for (const [role, paths] of VARIANT_WALKS) {
  test(`${role}: each of its tours plays to the end`, async ({ browser }, ti) => {
    const s = await openAs(browser, ti, role); const p = s.page;
    for (const path of paths) {
      await gotoModule(p, path);
      await p.getByRole("button", { name: "Help", exact: true }).click(); await p.getByRole("menuitem", { name: "Take the tour of this page" }).click();
      const b = bubble(p); await expect(b, path).toBeVisible();
      for (let k = 0; k < 12 && await b.getByRole("button", { name: /Next/ }).isVisible(); k++) await b.getByRole("button", { name: /Next/ }).click();
      await b.getByRole("button", { name: /Done/ }).click(); await expect(b).toBeHidden();
    }
    expect(s.errors).toEqual([]);
    await s.close();
  });
}
