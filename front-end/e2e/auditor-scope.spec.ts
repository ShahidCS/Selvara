import { test, expect, type Page } from "@playwright/test";
import { heading, nextPush, openAs, revokeSeededEngagement, switchTo } from "./helpers";

/* Security fix F1-01 (demonstration): management shares a control and an evidence item on an engagement; the external auditor then sees only
   those in Controls and Evidence, their Overview lists the engagement, and an unshared control's address shows "not found". */
const rows = (p: Page, name: string) => p.getByRole("table", { name, exact: true }).locator("tbody tr");
const ctlBadge = (p: Page) => p.locator(".nav-item", { has: p.locator(".lbl", { hasText: /^Controls & Tests$/ }) }).locator(".cnt");

test("an auditor sees only what management shared with their engagement", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await revokeSeededEngagement(p);
  await nextPush(p, "/ws/audits/AUD-01"); // client-side: a full load would reset the demonstration's data
  await expect(ctlBadge(p)).toHaveCount(1); // management sees the company's figure
  await p.getByRole("button", { name: "Send to auditor" }).click();
  await p.getByRole("dialog", { name: "Send to auditor" }).getByRole("button", { name: "Grant access" }).click();
  await expect(p.getByText("Auditor access granted", { exact: true }).first()).toBeVisible();
  await p.getByRole("tab", { name: "Shared with the auditor" }).click();
  await expect(p.getByText("The auditor sees only this engagement's framework and the items shared here")).toBeVisible();
  await p.getByLabel("Controls to share").selectOption("GOV-1");
  await p.getByRole("button", { name: "Share control" }).click();
  await p.getByLabel("Search evidence").fill("EV-205");
  await p.getByLabel("Evidence to share").selectOption("EV-205");
  await p.getByRole("button", { name: "Share evidence item" }).click();
  await expect(p.getByRole("button", { name: "Stop sharing GOV-1" })).toBeVisible();
  await expect(p.getByRole("button", { name: "Stop sharing EV-205" })).toBeVisible();

  await switchTo(p, "Morgan Blake");
  await nextPush(p, "/ws/overview");
  await expect(heading(p)).toHaveText("Your engagements");
  await expect(rows(p, "Your engagements")).toHaveCount(1);
  await expect(rows(p, "Your engagements").first()).toContainText("ISO 27001 surveillance");
  // no company-wide counts: the shared control passes, so no Controls badge and no control alerts in the bell
  await expect(ctlBadge(p)).toHaveCount(0);
  await p.getByRole("button", { name: /^Notifications/ }).click();
  const drawer = p.getByRole("dialog", { name: "Notifications" });
  await expect(drawer).toBeVisible();
  await expect(drawer).not.toContainText(/is failing|need evidence/);
  await p.keyboard.press("Escape");

  await nextPush(p, "/ws/controls");
  await expect(rows(p, "Controls")).toHaveCount(1);
  await expect(rows(p, "Controls").first()).toContainText("GOV-1");
  await nextPush(p, "/ws/evidence");
  await expect(rows(p, "Evidence")).toHaveCount(1);
  await expect(rows(p, "Evidence").first()).toContainText("EV-205");
  await nextPush(p, "/ws/policies");
  await expect(rows(p, "Policies")).toHaveText(["Nothing here yet."]); // nothing shared (H2: no search or filter is on)

  // the engagement lists the shared items read-only, linked to their records
  await nextPush(p, "/ws/audits/AUD-01");
  await p.getByRole("tab", { name: "Shared with the auditor" }).click();
  await expect(p.getByRole("link", { name: "GOV-1" })).toBeVisible();
  await expect(p.getByRole("button", { name: /^Stop sharing/ })).toHaveCount(0);
  await p.getByRole("link", { name: "GOV-1" }).click();
  await expect(heading(p)).not.toHaveText("Control not found");

  await nextPush(p, "/ws/controls/IAM-1");
  await expect(heading(p)).toHaveText("Control not found");
  await nextPush(p, "/ws/evidence/EV-204"); // waits for its first review: never shared, never shown
  await expect(heading(p)).toHaveText("Evidence not found");
  expect(s.errors).toEqual([]);
  await s.close();
});

/* As in production (server/ws/audits.ts liveFor): once the engagement's auditor access ends, it leaves the lead auditor's Audits list and
   what it shared is no longer shown. */
test("an engagement and what it shares leave the lead auditor's view when their access is revoked", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await revokeSeededEngagement(p);
  await nextPush(p, "/ws/audits/AUD-01"); // client-side: a full load would reset the demonstration's data
  await p.getByRole("button", { name: "Send to auditor" }).click();
  await p.getByRole("dialog", { name: "Send to auditor" }).getByRole("button", { name: "Grant access" }).click();
  await expect(p.getByText("Auditor access granted", { exact: true }).first()).toBeVisible();
  await p.getByRole("tab", { name: "Shared with the auditor" }).click();
  await p.getByLabel("Controls to share").selectOption("GOV-1");
  await p.getByRole("button", { name: "Share control" }).click();
  await expect(p.getByRole("button", { name: "Stop sharing GOV-1" })).toBeVisible();

  await switchTo(p, "Morgan Blake");
  await nextPush(p, "/ws/audits");
  await expect(rows(p, "Audits")).toHaveCount(1);
  await expect(rows(p, "Audits").first()).toContainText("ISO 27001 surveillance");

  await switchTo(p, "Jordan Avery");
  await nextPush(p, "/ws/audits/AUD-01");
  await p.getByRole("tab", { name: "Overview" }).click();
  await p.getByRole("button", { name: "Revoke auditor access" }).click();
  await p.getByLabel("Reason for revoking access").fill("Conflict of interest found at the audit firm");
  await p.getByRole("button", { name: "Revoke access" }).click();
  await expect(p.getByText("Auditor access revoked", { exact: true }).first()).toBeVisible();

  await switchTo(p, "Morgan Blake");
  await nextPush(p, "/ws/audits");
  await expect(rows(p, "Audits")).not.toContainText(["ISO 27001 surveillance"]);
  await nextPush(p, "/ws/audits/AUD-01");
  await expect(heading(p)).toHaveText("Audit not found");
  await nextPush(p, "/ws/controls/GOV-1");
  await expect(heading(p)).toHaveText("Control not found");
  expect(s.errors).toEqual([]);
  await s.close();
});
