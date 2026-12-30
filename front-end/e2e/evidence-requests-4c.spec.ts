import { test, expect, type Page } from "@playwright/test";
import { gotoModule, heading, nextPush, openAs, revokeSeededEngagement, switchTo } from "./helpers";

/* Phase 4c (WS4), in the demonstration build: an external auditor requests evidence for a control shared with their live engagement and sees
   only the requests they made (under Evidence, as they have no My Work); the company sets when Overdue starts and a new request shows the
   exact deadline in the company's time zone, while an earlier request keeps its own. Synthetic people only. */
const INSTRUCTIONS = "Upload the signed Q4 user access review record for the payments platform.";
async function fillRequest(p: Page, person: string) {
  const dlg = p.getByRole("dialog", { name: "Request evidence" });
  await dlg.getByLabel("Find a person").fill(person.split(" ")[0]);
  await dlg.getByLabel("Who should provide it").selectOption({ label: person });
  await dlg.getByLabel("Instructions").fill(INSTRUCTIONS);
  await dlg.getByRole("button", { name: "Send request" }).click();
  await expect(dlg).toBeHidden();
}
const status = (p: Page) => p.locator("main .meta-grid dt:text-is('Status') + dd");
const idOf = (p: Page) => new URL(p.url()).pathname.split("/").pop()!;

test("an external auditor requests evidence within their engagement and sees it in their own list", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  // management grants the auditor live access and shares one control with the engagement (the seeded AUD-06 is revoked first)
  await revokeSeededEngagement(p);
  await nextPush(p, "/ws/audits/AUD-01");
  await p.getByRole("button", { name: "Send to auditor" }).click();
  await p.getByRole("dialog", { name: "Send to auditor" }).getByRole("button", { name: "Grant access" }).click();
  await expect(p.getByText("Auditor access granted", { exact: true }).first()).toBeVisible();
  await p.getByRole("tab", { name: "Shared with the auditor" }).click();
  await p.getByLabel("Controls to share").selectOption("GOV-1");
  await p.getByRole("button", { name: "Share control" }).click();
  await expect(p.getByRole("button", { name: "Stop sharing GOV-1" })).toBeVisible();
  // a request management made on the same control: not the auditor's to see
  await nextPush(p, "/ws/controls/GOV-1");
  await p.getByRole("button", { name: "Request evidence" }).click();
  await fillRequest(p, "Sam Lee");
  await p.waitForURL(/\/ws\/work\/ER-\d+$/); const theirs = idOf(p);

  await switchTo(p, "Morgan Blake");
  await nextPush(p, "/ws/controls/GOV-1");
  await p.getByRole("button", { name: "Request evidence" }).click();
  await fillRequest(p, "Priya Nair");
  // the auditor's request page is under Evidence (they have no My Work)
  await p.waitForURL(/\/ws\/evidence\/ER-\d+$/); const mine = idOf(p);
  await expect(heading(p)).toHaveText(/^Evidence for GOV-1 /);
  await expect(status(p)).toContainText("Open");
  await expect(p.getByRole("main")).toContainText("Requested by Morgan Blake, assigned to Priya Nair");
  // their list: only the request they made
  await nextPush(p, "/ws/evidence");
  await p.getByRole("tab", { name: "Requests" }).click();
  const table = p.getByRole("table", { name: "Evidence requests" });
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(table.locator("tbody tr").first()).toContainText(mine);
  await expect(table).not.toContainText(theirs);
  await nextPush(p, `/ws/evidence/${theirs}`);
  await expect(heading(p)).toHaveText("Evidence request not found");
  // outside the engagement the control does not exist for them
  await nextPush(p, "/ws/controls/IAM-1");
  await expect(heading(p)).toHaveText("Control not found");
  // the assignee answers it as any request
  await switchTo(p, "Priya Nair");
  await nextPush(p, `/ws/work/${mine}`);
  await expect(p.getByRole("main")).toContainText("Requested by Morgan Blake");
  expect(s.errors).toEqual([]);
  await s.close();
});

test("the company sets when Overdue starts; a new request shows the set-time deadline, an earlier one keeps its own", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  // the company's time zone (Team & Rules), then a request made before the setting changes: due at the end of its day
  await gotoModule(p, "/ws/team");
  await p.getByRole("tab", { name: "Review cycles & SLAs" }).click();
  const tz = p.getByTestId("company-time-zone");
  await tz.getByLabel("Default time zone").selectOption("Asia/Karachi");
  await tz.getByRole("button", { name: "Save time zone" }).click();
  await expect(p.locator("#toast")).toContainText("Company time zone: Asia/Karachi");
  await nextPush(p, "/ws/controls/IAM-2");
  await p.getByRole("button", { name: "Request evidence" }).click();
  await fillRequest(p, "Priya Nair");
  await p.waitForURL(/\/ws\/work\/ER-\d+$/); const earlier = new URL(p.url()).pathname;
  await expect(p.getByTestId("er-due")).toContainText("end of day");
  // Evidence › Requests: Overdue from 17:00 on the due day
  await nextPush(p, "/ws/evidence");
  await p.getByRole("tab", { name: "Requests" }).click();
  const box = p.getByTestId("er-overdue");
  await box.getByRole("radio", { name: "At a set time" }).click();
  await box.getByLabel("Time on the due day (24-hour)").fill("17:00");
  await box.getByRole("button", { name: "Save time" }).click();
  await expect(p.locator("#toast")).toContainText("Overdue from 17:00 on the due day");
  await expect(box).toContainText("Asia/Karachi");
  // a new request: the exact deadline, in the company's zone
  await p.getByRole("button", { name: "Request evidence" }).click();
  await p.getByRole("dialog", { name: "Request evidence" }).getByLabel(/^Control/).selectOption({ index: 1 });
  await fillRequest(p, "Sam Lee");
  await p.waitForURL(/\/ws\/work\/ER-\d+$/);
  await expect(p.getByTestId("er-due").locator("time")).toHaveText(/^\d{1,2} [A-Z][a-z]{2} \d{4}, 17:00 PKT$/);
  // the earlier request keeps its deadline
  await nextPush(p, earlier);
  await expect(p.getByTestId("er-due")).toContainText("end of day");
  expect(s.errors).toEqual([]);
  await s.close();
});
