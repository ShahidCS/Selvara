import { test, expect } from "@playwright/test";
import { gotoModule, nextPush, openAs } from "./helpers";

/* WS7 (phase 2): every record page has Details and Activity tabs and a created and modified line; times read in the reader's time zone, with
   the zone's name; the zone can be chosen on Your account. The demonstration build (synthetic data in the browser). */
const FULL = /^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} [A-Z][A-Za-z0-9+:-]*$/;

test("record page: a change shows on the Activity tab with who and when, and the record's last modified line", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/issues/R-014");
  const tabs = p.getByRole("tablist", { name: "Record" });
  await expect(tabs.getByRole("tab", { name: "Details" })).toHaveAttribute("aria-selected", "true");
  await p.getByRole("button", { name: "In progress", exact: true }).click();
  await expect(p.getByTestId("record-stamps")).toContainText("Last modified by");
  await tabs.getByRole("tab", { name: "Activity" }).click();
  const panel = p.getByTestId("activity-panel");
  await expect(panel).toBeVisible();
  const first = panel.getByRole("listitem").first();
  await expect(first).toContainText("Status changed");
  await expect(first).toContainText("Open → In progress");
  await expect(first.locator("time").first()).toHaveText(FULL);
  await expect(first.locator("time").first()).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  // the tabs follow the arrow keys
  await tabs.getByRole("tab", { name: "Activity" }).focus();
  await p.keyboard.press("ArrowLeft");
  await expect(tabs.getByRole("tab", { name: "Details" })).toHaveAttribute("aria-selected", "true");
  await expect(tabs.getByRole("tab", { name: "Details" })).toBeFocused();
  expect(s.errors).toEqual([]);
  await s.close();
});

test("time zone: chosen on Your account, then every time reads in it with the zone's name", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/overview");
  await nextPush(p, "/auth/profile");
  const card = p.getByTestId("my-time-zone");
  await expect(card).toBeVisible();
  await card.getByLabel("Your time zone").selectOption("Asia/Karachi");
  await expect(card).toContainText(/PKT/); // the example of how times will read
  await card.getByRole("button", { name: "Save time zone" }).click();
  await expect(card).toContainText("You chose it.");
  await nextPush(p, "/ws/auditlog");
  const cell = p.getByRole("table").first().locator("tbody tr").first().locator("time").first();
  await expect(cell).toHaveText(/ PKT$/);
  await expect(cell).toHaveAttribute("title", / UTC$/); // the same instant in UTC, in the tooltip
  expect(s.errors).toEqual([]);
  await s.close();
});

test("a value that is only a date stays a date (no time invented); a framework requirement's Activity opens in a dialog", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/evidence");
  const updated = p.getByRole("table").first().locator("tbody tr").first().locator("time").first();
  await expect(updated).toHaveText(/^\d{1,2} [A-Z][a-z]{2} \d{4}$/);
  await expect(updated).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}$/);
  await gotoModule(p, "/ws/frameworks/iso27001");
  await p.locator("button.fwreq-head").first().click();
  await p.getByRole("button", { name: /^Activity of requirement / }).first().click();
  await expect(p.getByRole("dialog", { name: /^Activity: / })).toBeVisible();
  await expect(p.getByTestId("activity-panel")).toBeVisible();
  expect(s.errors).toEqual([]);
  await s.close();
});
