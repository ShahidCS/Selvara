import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { confirmItsYou, gotoModule, nextPush, openAs, switchTo } from "./helpers";
import { still } from "./still";

/* Phase 5 drafts: automation rules, data retention and presence. One session per test where approvals must survive (they live in memory). */
const axe = async (p: Page) => {
  await still(p); const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id} x${v.nodes.length}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`);
};

test("a rule is saved as a draft, a different admin approves turning it on, then it runs", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/team");
  await p.getByRole("tab", { name: "Automation rules" }).click();
  await p.getByLabel("Rule name").fill("Failing controls get an issue");
  await p.getByLabel("Then").selectOption({ label: "Open an issue (once per record)" });
  await p.getByRole("button", { name: "Save draft" }).click();
  await expect(p.getByRole("row", { name: /Failing controls get an issue/ }).last()).toContainText("Draft");
  expect(await axe(p)).toEqual([]);
  await p.getByRole("button", { name: "Turn on: Failing controls get an issue" }).click();
  await p.getByRole("dialog").getByLabel(/^Reason/).fill("Agreed in the risk committee");
  await p.getByRole("dialog").getByRole("button", { name: "Request approval" }).click();
  await expect(p.getByRole("row", { name: /Failing controls get an issue/ }).last()).toContainText("Pending approval");

  await switchTo(p, "Casey Morgan");
  await nextPush(p, "/ws/team");
  await p.getByRole("tab", { name: "Automation rules" }).click();
  await p.getByRole("button", { name: /^Approve/ }).first().click();
  await p.getByRole("dialog").getByRole("textbox").fill("Checked the rule and agreed");
  await p.getByRole("dialog").getByRole("button", { name: /Approve|Confirm/ }).last().click();
  await confirmItsYou(p); // BP-029: a rule is privileged
  await expect(p.getByRole("row", { name: /Failing controls get an issue/ }).last()).toContainText("Active");
  await p.getByRole("button", { name: "Run now: Failing controls get an issue" }).click();
  await expect(p.getByRole("row", { name: /Failing controls get an issue/ }).last()).toContainText(/\d+ of \d+/);
  await s.close();
});

test("data retention: shorter needs approval and never goes below the minimum; a legal hold is shown", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/team");
  await p.getByRole("tab", { name: "Data retention" }).click();
  expect(await axe(p)).toEqual([]);
  await p.getByRole("button", { name: "More actions for Audit logs" }).click();
  await p.getByRole("menuitem", { name: "Change retention: Audit logs" }).click();
  await p.getByLabel(/^Keep for/).fill("24");
  // if this fails, the typed period went elsewhere (focus moved while typing) and Save would quietly keep 84 months and close the dialog
  await expect(p.getByLabel(/^Keep for/), "the period typed is in the field").toHaveValue("24");
  await p.getByLabel(/^Reason/).fill("Testing the minimum rule");
  await p.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(p.getByRole("dialog"), "a refused change keeps the dialog open").toBeVisible();
  await expect(p.getByRole("dialog").getByRole("alert")).toContainText("at least 60 months");
  await p.getByLabel(/^Keep for/).fill("72");
  await expect(p.getByLabel(/^Keep for/), "the period typed is in the field").toHaveValue("72");
  await p.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(p.getByText("A shorter period needs a different company admin to approve")).toBeVisible();
  await expect(p.getByRole("row", { name: /Audit logs/ }).last().getByRole("cell").nth(3), "the Awaiting approval column").toHaveText("6 years");
  await p.getByRole("button", { name: "More actions for Control evidence" }).click();
  await p.getByRole("menuitem", { name: "Place legal hold: Control evidence" }).click();
  await p.getByLabel(/^Reason/).fill("Regulator inquiry REF-1234 opened");
  await p.getByRole("dialog").getByRole("button", { name: "Place hold" }).click();
  await expect(p.getByRole("row", { name: /Control evidence/ }).last()).toContainText("Legal hold");
  await s.close();
});

/* The cause of the retention flake, made deterministic. fill() focuses a field and then types into whatever is focused, in two steps; the
   dialog moves focus to its first field (Reason) one frame after opening. On a slow runner that frame fell between the two steps, so "24"
   went into Reason. Here "Keep for" is focused before the frame runs, which must not take focus away from it. */
test("a dialog's opening focus does not take focus from a field already chosen", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/team");
  await p.getByRole("tab", { name: "Data retention" }).click();
  // open the dialog and focus "Keep for" in the same task: the dialog's opening frame cannot have run yet
  await p.getByRole("button", { name: "More actions for Audit logs" }).click();
  const before = await p.getByRole("menuitem", { name: "Change retention: Audit logs" }).evaluate((b) => new Promise<boolean>((done) => {
    const pick = () => { const f = document.getElementById("rt-m") as HTMLInputElement | null; if (!f) return false; f.focus(); f.select(); return true; };
    const mo = new MutationObserver(() => { if (pick()) { mo.disconnect(); done(!document.querySelector(".modal.on")); } });
    mo.observe(document.body, { childList: true, subtree: true });
    (b as HTMLButtonElement).click();
  }));
  expect(before, "Keep for was focused before the dialog's opening frame").toBe(true);
  const dlg = p.getByRole("dialog");
  await expect(dlg).toHaveClass(/\bon\b/); // the opening frame has run
  await expect(dlg.getByLabel(/^Keep for/)).toBeFocused();
  await p.keyboard.insertText("24");
  await expect(dlg.getByLabel(/^Keep for/)).toHaveValue("24");
  await expect(dlg.getByLabel(/^Reason/)).toHaveValue("");
  await s.close();
});

test("presence: a second person on the same record is shown; editing at the same time warns", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const a = s.page;
  await gotoModule(a, "/ws/policies/P-001");
  const b = await a.context().newPage();
  await b.addInitScript(() => { try { localStorage.setItem("assurance.v1", JSON.stringify({ role: "admin2", collapsed: false, theme: "light", signedIn: true })); } catch { /* ignore */ } });
  await gotoModule(b, "/ws/policies/P-001");
  await expect(a.getByRole("status").filter({ hasText: "Also here:" })).toContainText("Casey Morgan", { timeout: 10_000 });
  await expect(b.getByRole("status").filter({ hasText: "Also here:" })).toContainText("Jordan Avery", { timeout: 10_000 });
  expect(await axe(a)).toEqual([]);
  // both open the edit page of the same record: each is warned about the other
  await nextPush(a, "/ws/policies/P-001/edit"); await nextPush(b, "/ws/policies/P-001/edit");
  await expect(a.getByRole("status").filter({ hasText: "also editing this record" })).toContainText("Casey Morgan", { timeout: 10_000 });
  await b.close();
  await expect(a.getByRole("status").filter({ hasText: /Also here:|also editing/ })).toHaveCount(0, { timeout: 20_000 });
  await s.close();
});
