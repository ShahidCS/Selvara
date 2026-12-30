import { test, expect } from "@playwright/test";
import { enabledButtons, gotoModule, heading, nextPush, openAs, pathOf, switchTo } from "./helpers";

/* (d) employee / auditor are read-only on the modules they can open, and cannot open the rest. */
test("employee: no enabled policy edit/approve/publish controls", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "employee");
  await gotoModule(s.page, "/ws/policies");
  expect(await enabledButtons(s.page, /^(New policy|Add|Edit|Approve|Publish|Submit|Delete|Reassign)/i)).toEqual([]);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("employee: cannot decide access requests", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "employee");
  await gotoModule(s.page, "/ws/access");
  const tab = s.page.locator("main button", { hasText: /Access requests/ }).first();
  if (await tab.count()) await tab.click();
  expect(await enabledButtons(s.page, /^(Approve|Deny|Reject|Decide|Create review)/i)).toEqual([]);
  await s.close();
});

test("employee: cannot open the Risk Register", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "employee");
  await s.page.goto("/ws/risk");
  await expect(s.page).toHaveURL(/\/ws\/work$/); // the guard sends a Member to their landing page, My Work
  await s.close();
});

test("auditor: no enabled management actions on an audit", async ({ browser }, ti) => {
  // as in production, the lead sees the engagement only while their access is live: management grants it first
  const s = await openAs(browser, ti, "admin");
  await gotoModule(s.page, "/ws/audits/AUD-01");
  await s.page.getByRole("button", { name: "Send to auditor" }).click();
  await s.page.getByRole("dialog", { name: "Send to auditor" }).getByRole("button", { name: "Grant access" }).click();
  await expect(s.page.getByText("Auditor access granted", { exact: true }).first()).toBeVisible();
  await switchTo(s.page, "Morgan Blake");
  await nextPush(s.page, "/ws/audits/AUD-01");
  await expect(heading(s.page)).toBeVisible(); await expect(heading(s.page)).not.toHaveText(/not found/i);
  expect(pathOf(s.page)).toBe("/ws/audits/AUD-01");
  expect(await enabledButtons(s.page, /(Advance stage|Send to auditor|Freeze|Complete|Create issue|End access|New audit|Advance)/i)).toEqual([]);
  await s.close();
});

test("auditor: policies are read-only", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "auditor");
  await gotoModule(s.page, "/ws/policies");
  expect(await enabledButtons(s.page, /^(New policy|Add|Edit|Approve|Publish)/i)).toEqual([]);
  await s.close();
});

test("auditor: cannot open the Risk Register or admin space", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "auditor");
  await s.page.goto("/ws/risk");
  await expect(s.page).not.toHaveURL(/\/ws\/risk$/);
  await s.page.goto("/admin/customers");
  await expect(s.page).not.toHaveURL(/\/admin\//);
  await s.close();
});

/* Add framework: shown only to roles that may add one (fwCanAdmin; the service refuses anyone else). */
test("auditor: no Add framework button, and the add page explains instead of showing the form", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "auditor");
  await gotoModule(s.page, "/ws/frameworks");
  await expect(s.page.getByRole("button", { name: "Add framework" })).toHaveCount(0);
  await gotoModule(s.page, "/ws/frameworks/new");
  await expect(s.page.getByText("Only a company admin or control owner can add a framework.")).toBeVisible();
  await expect(s.page.getByLabel(/Short name/i)).toHaveCount(0);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("admin: sees Add framework and opens the form", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin");
  await gotoModule(s.page, "/ws/frameworks");
  await s.page.getByRole("button", { name: "Add framework" }).click();
  await expect(s.page).toHaveURL(/\/ws\/frameworks\/new$/);
  await expect(s.page.getByLabel(/Short name/i)).toBeVisible();
  await expect(s.page.getByText("Only a company admin or control owner can add a framework.")).toHaveCount(0);
  expect(s.errors).toEqual([]);
  await s.close();
});
