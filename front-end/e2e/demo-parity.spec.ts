import { test, expect, type Page } from "@playwright/test";
import { gotoModule, openAs } from "./helpers";

/* The demonstration enforces production's rule (server/ws) in these places; tests/unit/demo-parity-followups.test.ts covers each rule.
   Synthetic data only: Priya Nair is the Member persona, Sam Lee the Risk Analyst. */
const table = (p: Page, name: string) => p.getByRole("table", { name, exact: true });
const rows = (p: Page, name: string) => table(p, name).locator("tbody tr");

test("a Member sees only their own accounts and requests in Access, and no reviews", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "employee"); const p = s.page;
  await gotoModule(p, "/ws/access");
  await expect(rows(p, "Access grants")).toHaveCount(1);
  await expect(rows(p, "Access grants").first()).toContainText("Priya Nair");
  await p.getByRole("tab", { name: "Access requests", exact: true }).click();
  await expect(rows(p, "Access requests")).toHaveCount(1);
  await expect(rows(p, "Access requests").first()).toContainText("Priya Nair");
  await expect(table(p, "Access requests")).not.toContainText("Sam Lee");
  await p.getByRole("tab", { name: "Access reviews", exact: true }).click();
  await expect(p.getByText("No access reviews")).toBeVisible();
  await expect(p.getByText("Access reviews are run by your company admins and control owners.")).toBeVisible();
  expect(s.errors).toEqual([]);
  await s.close();
});

test("a Risk Analyst requests access for themselves only, from My Work", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "analyst"); const p = s.page;
  await gotoModule(p, "/ws/work");
  await p.getByRole("button", { name: "Request access" }).click();
  const dlg = p.getByRole("dialog", { name: "Request access" });
  await expect(dlg.getByLabel("User")).toHaveValue("Sam Lee");
  await expect(dlg.getByLabel("User")).toHaveAttribute("readonly", "");
  await expect(dlg.getByText("You can request access for yourself only.")).toBeVisible();
  await dlg.getByLabel(/^System/).fill("Analytics warehouse");
  await dlg.getByRole("button", { name: "Submit request" }).click();
  await expect(p.locator("#toast")).toContainText("Access request submitted");
  expect(s.errors).toEqual([]);
  await s.close();
});

async function openRisk(p: Page, id: string) {
  await gotoModule(p, "/ws/risk");
  await p.getByRole("tab", { name: "Register", exact: true }).click();
  await rows(p, "Risk register").filter({ hasText: id }).first().locator("td").nth(1).click();
}

test("a risk's own address opens that risk in the register, and another one's opens that one", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "analyst"); const p = s.page;
  for (const id of ["RK-01", "RK-02"]) { await gotoModule(p, `/ws/risk/${id}`); await expect(p.locator("#riskDetail")).toContainText(id); await expect(p.getByRole("tab", { name: "Register", exact: true })).toHaveAttribute("aria-selected", "true"); }
  expect(s.errors).toEqual([]);
  await s.close();
});

test("closing a risk is for a Company Admin or Control Owner: a Risk Analyst sees why it is disabled", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "analyst"); const p = s.page;
  await openRisk(p, "RK-01");
  const close = p.getByRole("button", { name: "Close risk" });
  await expect(close).toBeDisabled();
  await expect(p.getByText("Not permitted: closing a risk requires admin or owner.").first()).toBeVisible();
  expect(s.errors).toEqual([]);
  await s.close();

  const a = await openAs(browser, ti, "admin");
  await openRisk(a.page, "RK-01");
  await expect(a.page.getByRole("button", { name: "Close risk" })).toBeEnabled();
  expect(a.errors).toEqual([]);
  await a.close();
});
