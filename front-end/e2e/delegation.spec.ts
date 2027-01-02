import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { gotoModule, nextPush, openAs, pickOption, switchTo } from "./helpers";
import { still } from "./still";

/* Phase 5, step 2: delegation of a named approver slot. One session throughout, because delegations and policies live in memory.
   WS1: it lives on Settings › Your account › Out of office & delegation, every change asks for a fresh step-up ("Confirm it's you", the
   demonstration's on-screen code), and banners across the app show an active delegation to the delegator and to the delegate. */
const card = (p: Page) => p.getByRole("region", { name: "Delegate your approvals" });
/** Confirms the step-up with the demonstration's on-screen code. */
async function confirmItsYou(p: Page, button: RegExp) {
  const dlg = p.getByRole("dialog", { name: "Confirm it's you" });
  await expect(dlg).toBeVisible();
  const code = (await dlg.locator(".demo-code-value").innerText()).trim();
  await dlg.getByLabel("Authentication code").fill(code);
  await dlg.getByRole("button", { name: button }).click();
  await expect(dlg).toHaveCount(0);
}

test("an admin delegates the approver slot; the delegate approves a policy on their behalf, recorded as such", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "owner");
  const p = s.page;
  // Owen Hart writes a policy and names Jordan Avery as the approver
  await gotoModule(p, "/ws/policies");
  await p.getByRole("button", { name: "New policy" }).click();
  await p.getByLabel(/^Policy name/).fill("Delegation Test Policy");
  await p.getByLabel("Policy text").fill("Used to test delegation of the named approver.");
  await p.getByRole("button", { name: "Create policy" }).click();
  await expect(p).toHaveURL(/\/ws\/policies\/P-[\w-]+$/);
  const url = new URL(p.url()).pathname;
  await p.getByRole("button", { name: "Submit for review" }).click();
  await pickOption(p, /^Named approver/, "Jordan Avery");
  await p.getByRole("dialog").getByRole("button", { name: "Submit for review" }).click();
  await expect(p.getByText("Jordan Avery (Company Admin)")).toBeVisible();

  // Casey Morgan is not the named approver: Approve is disabled, with the reason
  await switchTo(p, "Casey Morgan");
  await nextPush(p, url);
  await expect(p.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();

  // Jordan Avery delegates to Casey Morgan from Your account › Out of office & delegation
  await switchTo(p, "Jordan Avery");
  await nextPush(p, "/auth/delegation");
  await expect(card(p)).toBeVisible();
  const go = card(p).getByRole("button", { name: "Delegate my approvals" });
  await expect(go).toBeDisabled(); // a reason is needed
  await card(p).getByLabel("Delegate to").selectOption("Casey Morgan");
  await card(p).getByLabel("For").selectOption("3");
  await card(p).getByLabel(/^Reason/).fill("Away on leave until Thursday");
  // the section is accessible
  await p.waitForTimeout(400);
  await still(p); const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id} x${v.nodes.length}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`);
  expect(bad, bad.join("\n")).toEqual([]);
  await go.click();
  await confirmItsYou(p, /^Confirm and delegate$/);
  await expect(card(p)).toContainText("Delegated to Casey Morgan");
  await expect(card(p).getByRole("button", { name: "End delegation", exact: true })).toBeVisible();

  // across the app: the banner says to whom and until when
  await nextPush(p, "/ws/work");
  const out = p.getByTestId("delegation-banner-out");
  await expect(out).toContainText("Your approvals are delegated to Casey Morgan until");
  await expect(out).toContainText("Delegated"); // status: icon and word
  await expect(out.getByRole("button", { name: "End delegation", exact: true })).toBeVisible();

  // Casey sees what was delegated (a banner and the section), and can now approve for Jordan
  await switchTo(p, "Casey Morgan");
  const covering = p.getByTestId("delegation-banner-in");
  await expect(covering).toContainText("You are covering Jordan Avery's approvals until");
  await nextPush(p, "/auth/delegation");
  await expect(p.getByRole("region", { name: "Delegated to you" })).toContainText("Jordan Avery");
  await nextPush(p, url);
  const approve = p.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeEnabled();
  await approve.click();
  await p.getByRole("dialog").getByLabel(/^Approval reason/).fill("Reviewed the text with the policy owner");
  await p.getByRole("dialog").getByRole("button", { name: /^Approve \(immutable\)/ }).click();
  await expect(p.getByText("Approved: version is now immutable")).toBeVisible();
  // the version history says who it was for
  const versions = p.getByRole("table").filter({ hasText: "Approved by" }); // one field per column: the approver, and who they acted for
  await expect(versions.getByRole("columnheader", { name: "On behalf of" })).toBeVisible();
  await expect(versions).toContainText("Casey Morgan");
  await expect(versions).toContainText("Jordan Avery (delegation)");

  // the delegate's banner can be dismissed for this session
  await covering.getByRole("button", { name: /^Dismiss the banner about Jordan Avery's approvals/ }).click();
  await expect(covering).toHaveCount(0);
  await nextPush(p, "/ws/overview");
  await expect(p.getByTestId("delegation-banner-in")).toHaveCount(0);

  // the audit log reads "Casey Morgan on behalf of Jordan Avery"
  await nextPush(p, "/ws/auditlog");
  await expect(p.getByTestId("audit-behalf").first()).toContainText("Jordan Avery");

  expect(s.errors).toEqual([]);
  await s.close();
});

test("End delegation from the banner asks for a step-up; then the delegate can no longer decide", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "owner");
  const p = s.page;
  await gotoModule(p, "/ws/policies");
  await p.getByRole("button", { name: "New policy" }).click();
  await p.getByLabel(/^Policy name/).fill("Delegation Revoke Policy");
  await p.getByLabel("Policy text").fill("Used to test ending a delegation.");
  await p.getByRole("button", { name: "Create policy" }).click();
  const url = new URL(p.url()).pathname;
  await p.getByRole("button", { name: "Submit for review" }).click();
  await pickOption(p, /^Named approver/, "Jordan Avery");
  await p.getByRole("dialog").getByRole("button", { name: "Submit for review" }).click();
  await switchTo(p, "Jordan Avery");
  await nextPush(p, "/auth/delegation");
  await card(p).getByLabel("Delegate to").selectOption("Casey Morgan");
  await card(p).getByLabel(/^Reason/).fill("Out for the afternoon, covering");
  await card(p).getByRole("button", { name: "Delegate my approvals" }).click();
  await confirmItsYou(p, /^Confirm and delegate$/);
  await expect(card(p)).toContainText("Delegated to Casey Morgan");

  // extend it within the 14-day maximum (another step-up)
  await card(p).getByLabel("Extend by").selectOption("2");
  await card(p).getByLabel(/^Reason for the extension/).fill("The trip was extended by two days");
  await card(p).getByRole("button", { name: "Extend delegation" }).click();
  await confirmItsYou(p, /^Confirm and extend$/);
  await expect(p.getByText("Delegation extended by 2 days")).toBeVisible();

  // cancelling the step-up changes nothing
  await nextPush(p, "/ws/overview");
  const out = p.getByTestId("delegation-banner-out");
  await out.getByRole("button", { name: "End delegation", exact: true }).click();
  await p.getByRole("dialog", { name: "Confirm it's you" }).getByRole("button", { name: "Cancel" }).click();
  await expect(out).toBeVisible();
  // ending it from the banner, with the step-up
  await out.getByRole("button", { name: "End delegation", exact: true }).click();
  await confirmItsYou(p, /^Confirm and end$/);
  await expect(p.getByText("Delegation ended")).toBeVisible();
  await expect(p.getByTestId("delegation-banner-out")).toHaveCount(0);
  await nextPush(p, "/auth/delegation");
  await expect(card(p).getByRole("button", { name: "Delegate my approvals" })).toBeVisible();
  await switchTo(p, "Casey Morgan");
  await expect(p.getByTestId("delegation-banner-in")).toHaveCount(0);
  await nextPush(p, url);
  await expect(p.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  expect(s.errors).toEqual([]);
  await s.close();
});

test("roles that cannot hold an approver slot are not offered delegation", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "employee");
  const p = s.page;
  await gotoModule(p, "/ws/work?tab=delegation"); // an old link: it opens the section, which says who it is for
  await expect(p).toHaveURL(/\/auth\/delegation$/);
  await expect(p.getByText("Delegating approvals is for company admins and owners")).toBeVisible();
  await expect(card(p)).toHaveCount(0);
  await expect(p.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Out of office & delegation" })).toHaveCount(0);
  await nextPush(p, "/ws/work");
  await expect(p.getByRole("tab")).toHaveText(["Tasks", "Policies"]);
  await expect(p.getByRole("link", { name: "Away? Delegate your approvals" })).toHaveCount(0);
  await s.close();
});
