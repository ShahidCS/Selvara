import { test, expect } from "@playwright/test";
import { gotoModule, nextPush, openAs, switchTo } from "./helpers";

/* GAP-028/GAP-045 in the demonstration build (owner decision 2026-12-06, option A): the owner path from My Work on the synthetic demo data,
   with the same dialogs as production (e2e/api/low-batch4b.api.spec.ts). The Employee persona owns an issue (R-041), a treatment action (on
   RK-05) and an AI system (AI-05) in modules their role cannot open, and updates them from My Work; a closure they propose waits for a
   colleague who opens Issues, listed in that colleague's My Work. tests/unit/demoOwnerPath.test.ts covers every rule. */
test("demo owner path: the Employee updates the issue, treatment action and AI system they own from My Work", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "employee"); const p = s.page;
  await gotoModule(p, "/ws/work");
  const tasks = p.getByTestId("my-tasks").getByRole("list", { name: "Open tasks" });
  await expect(tasks.getByText("AI signals")).toBeVisible();

  // the issue: a progress note, a fix description that is too short (refused), then a proposal that waits for a colleague
  const issueTask = tasks.getByRole("button", { name: "Update: R-041 Awareness training below 95% target" });
  await issueTask.click();
  const issue = p.getByRole("dialog", { name: "Update your issue" });
  await issue.getByLabel("Add a progress note").fill("Reminder sent to the three teams below target.");
  await issue.getByRole("button", { name: "Add note" }).click();
  await expect(issue.getByRole("list", { name: "Progress notes, newest first" }).getByText("Reminder sent to the three teams below target.")).toBeVisible();
  await issue.getByLabel("What was fixed").fill("Done.");
  await issue.getByRole("button", { name: "Propose closure" }).click();
  await expect(issue.getByText("Describe the fix in at least 10 characters.")).toBeVisible();
  await expect(issue.getByText("Awaiting verification.")).toHaveCount(0);
  await issue.getByLabel("What was fixed").fill("Completion is at 96% after the reminders.");
  await issue.getByRole("button", { name: "Propose closure" }).click();
  await expect(issue.getByText("Awaiting verification.")).toBeVisible();
  await expect(issue.getByRole("button", { name: "Withdraw proposal" })).toBeVisible();
  await issue.getByRole("button", { name: "Close", exact: true }).last().click(); // the footer button (the header has the X)
  await expect(issue).toBeHidden();
  await expect(issueTask).toBeVisible(); // still open: the owner never closes it

  // the treatment action: a note, then done (it leaves My tasks)
  const actionTask = tasks.getByRole("button", { name: "Update: Collect sign-off on the platform runbook handover" });
  await actionTask.click();
  const action = p.getByRole("dialog", { name: "Update your treatment action" });
  await action.getByLabel("Add a progress note").fill("Asked the platform team for their sign-off.");
  await action.getByRole("button", { name: "Add note" }).click();
  await expect(action.getByText("Asked the platform team for their sign-off.")).toBeVisible();
  await action.getByRole("button", { name: "Mark done" }).click();
  await expect(action).toBeHidden();
  await expect(actionTask).toHaveCount(0);

  // the AI system: its description, and a signal dismissed with a reason (a short one is refused first)
  await p.getByTestId("your-ai-systems").getByRole("button", { name: "Update AI-05 Solstice Assistant (staff use)" }).click();
  const ai = p.getByRole("dialog", { name: "Update your AI system" });
  await ai.getByLabel("Purpose").fill("Internal drafting and search");
  await ai.getByRole("button", { name: "Save description" }).click();
  await expect(p.locator("#toast")).toContainText("Description saved");
  await ai.getByRole("button", { name: "Dismiss", exact: true }).click();
  await ai.getByLabel("Why dismiss it?").fill("No");
  await ai.getByRole("button", { name: "Dismiss signal" }).click();
  await expect(ai.getByText("Give a reason of at least 10 characters.")).toBeVisible();
  await ai.getByLabel("Why dismiss it?").fill("Redaction worked; reminder sent to staff");
  await ai.getByRole("button", { name: "Dismiss signal" }).click();
  await expect(ai.getByText("No open signals.")).toBeVisible();
  await ai.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(tasks.getByText("AI signals")).toHaveCount(0);
  expect(s.errors).toEqual([]);

  // a colleague who opens Issues (here the Risk Analyst) finds the closure waiting in their own My Work, as in production, and verifies the
  // fix on the issue's page after reading the owner's note
  await switchTo(p, "Sam Lee");
  await nextPush(p, "/ws/work");
  const verifyTask = p.getByTestId("my-tasks").getByRole("listitem").filter({ hasText: "Verify closure of R-041 Awareness training below 95% target" });
  await expect(verifyTask).toBeVisible(); // the row no longer carries a line under its title; who proposed it is on the record, asserted below
  await verifyTask.getByRole("button").click();
  await expect(p).toHaveURL(/\/ws\/issues\/R-041$/);
  await expect(p.getByTestId("issue-progress-notes").getByText("Reminder sent to the three teams below target.")).toBeVisible();
  await expect(p.getByText("Closure awaiting verification")).toBeVisible();
  await expect(p.getByText("Proposed by Priya Nair: Completion is at 96% after the reminders.")).toBeVisible();
  await p.getByRole("button", { name: "Verify and close" }).click();
  const verify = p.getByRole("dialog", { name: "Verify and close" });
  await verify.getByLabel(/^Verification note/).fill("Checked the completion report");
  await verify.getByRole("button", { name: "Verify and close" }).click();
  await expect(p.locator("#toast")).toContainText("Verified: issue closed");
  await expect(p.getByText("Closure awaiting verification")).toHaveCount(0);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("demo owner path: the Risk Analyst raises an issue from a signal on the AI system they own, and works on it in Issues", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "analyst"); const p = s.page;
  await gotoModule(p, "/ws/work");
  await p.getByTestId("your-ai-systems").getByRole("button", { name: "Update AI-07 Risk narrative drafting assistant" }).click();
  const ai = p.getByRole("dialog", { name: "Update your AI system" });
  await ai.getByRole("button", { name: "Raise issue" }).click();
  await expect(p.locator("#toast")).toContainText("raised; you own it");
  await expect(ai.getByText("No open signals.")).toBeVisible();
  await ai.getByRole("button", { name: "Close", exact: true }).last().click();
  // the analyst opens Issues, so the new issue's task opens its page instead of the owner path
  const row = p.getByTestId("my-tasks").getByRole("list", { name: "Open tasks" }).getByRole("listitem").filter({ hasText: "AI signal: A draft cited a control that is not in the register" });
  await expect(row.getByRole("button", { name: "Open" })).toBeVisible();
  await expect(row.getByRole("button", { name: /^Update/ })).toHaveCount(0);
  expect(s.errors).toEqual([]);
  await s.close();
});
