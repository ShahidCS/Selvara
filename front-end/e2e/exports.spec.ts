import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { confirmItsYou, gotoModule, heading, nextPush, openAs, switchTo } from "./helpers";

/* WS3 (phase 3a, owner decisions D6, D8, D10), in the demonstration build: no floating "N selected · Export selected" bar anywhere; selection
   only where a real bulk action exists; one Export in the table toolbar for the people allowed to export; a sensitive export asks for a fresh
   second factor first. Synthetic data only. */

for (const [path, table, action] of [["/ws/controls", "Controls", "Assign owner"], ["/ws/evidence", "Evidence", "Assign reviewer"], ["/ws/access", "Access grants", "Start recertification"]] as const) {
  test(`${table}: selecting rows offers the bulk action in the table, never a floating export bar`, async ({ browser }, ti) => {
    const s = await openAs(browser, ti, "admin"); const p = s.page;
    await gotoModule(p, path);
    const t = p.getByRole("table", { name: table, exact: true });
    await t.locator("tbody input[type=checkbox]").first().check();
    const bar = p.getByRole("toolbar", { name: /Actions for 1 selected/ });
    await expect(bar).toBeVisible();
    await expect(bar.getByRole("button", { name: action })).toBeVisible();
    await expect(p.getByRole("button", { name: /Export selected/ })).toHaveCount(0);
    await expect(p.locator(".dt-bulk")).toHaveCount(0);
    expect(await bar.evaluate((el) => getComputedStyle(el).position)).toBe("static");
    expect(s.errors).toEqual([]);
    await s.close();
  });
}

test("tables without a bulk action have no selection checkboxes", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  for (const [path, table] of [["/ws/policies", "Policies"], ["/ws/vendors", "Third parties"], ["/ws/people", "People"]] as const) {
    await gotoModule(p, path);
    await expect(p.getByRole("table", { name: table, exact: true })).toBeVisible();
    await expect(p.getByRole("table", { name: table, exact: true }).locator("input[type=checkbox]")).toHaveCount(0);
  }
  await s.close();
});

test("the toolbar Export is offered to a company admin and not to an analyst (default export permission)", async ({ browser }, ti) => {
  const a = await openAs(browser, ti, "admin");
  await gotoModule(a.page, "/ws/controls");
  await expect(a.page.getByRole("button", { name: "Export Controls" })).toBeVisible();
  await a.page.getByRole("button", { name: "Export Controls" }).click(); // one Export button: the list as filtered, and the Control list
  const [dl] = await Promise.all([a.page.waitForEvent("download"), a.page.getByRole("menuitem", { name: /^List of controls/ }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^demo-controls-\d{8}T\d{6}Z\.csv$/);
  expect(readFileSync((await dl.path())!, "utf8").split("\r\n")[0]).toBe('"Control","Title","Domain","Mapped to","Owner","Status"');
  // BP-006: the second export is the Control list; the Statement of Applicability is a report
  await a.page.getByRole("button", { name: "Export Controls" }).click();
  await expect(a.page.getByRole("menuitem", { name: /Statement of Applicability/ })).toHaveCount(0);
  const [list] = await Promise.all([a.page.waitForEvent("download"), a.page.getByRole("menuitem", { name: /^Control list/ }).click()]);
  expect(list.suggestedFilename()).toBe("control-list.csv");
  await a.close();
  const n = await openAs(browser, ti, "analyst");
  await gotoModule(n.page, "/ws/controls");
  await expect(n.page.getByRole("table", { name: "Controls", exact: true })).toBeVisible();
  await expect(n.page.getByRole("button", { name: "Export Controls" })).toHaveCount(0);
  await expect(n.page.getByRole("table", { name: "Controls", exact: true }).locator("input[type=checkbox]")).toHaveCount(0); // analysts cannot change owners
  expect(n.errors).toEqual([]);
  await n.close();
});

test("a sensitive export (the account inventory) asks for a fresh second factor first; cancelling exports nothing", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/access");
  await p.getByRole("button", { name: "Export Access grants" }).click();
  const dlg = p.getByRole("dialog", { name: "Confirm it's you" });
  await expect(dlg).toBeVisible();
  await expect(dlg).toContainText("Your company asks for a fresh confirmation before this export");
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await expect(dlg).toHaveCount(0);
  await p.getByRole("button", { name: "Export Access grants" }).click();
  const code = (await p.locator(".demo-code-value").innerText()).trim();
  await p.getByLabel("Authentication code").fill("000000");
  await p.getByRole("button", { name: "Confirm and export" }).click();
  await expect(p.getByRole("dialog").getByRole("alert")).toContainText(/not correct/);
  const fresh = (await p.locator(".demo-code-value").innerText()).trim(); expect(fresh).not.toBe(""); void code;
  await p.getByLabel("Authentication code").fill(fresh);
  const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Confirm and export" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^demo-access-\d{8}T\d{6}Z\.csv$/);
  expect(readFileSync((await dl.path())!, "utf8").split("\r\n")[0]).toBe('"User","System","Level","Granted","Status","Source"');
  expect(s.errors).toEqual([]);
  await s.close();
});

test("Team & Rules: a company admin narrows who may export at once; widening waits for a second company admin", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/team");
  await p.getByRole("tab", { name: "Export permissions" }).click();
  const t = p.getByRole("table", { name: "Export permissions" });
  await expect(t).toContainText("Company Admin, Process Owner, External Auditor");
  await p.getByRole("button", { name: "Change who may export Controls" }).click();
  await p.getByRole("dialog").getByLabel("External Auditor").uncheck();
  await p.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(t.getByRole("row", { name: /^Controls/ })).toContainText("Company Admin, Process Owner");
  await expect(t.getByRole("row", { name: /^Controls/ })).not.toContainText("External Auditor");
  await p.getByRole("button", { name: "Change who may export Controls" }).click();
  await p.getByRole("dialog").getByLabel("Risk Analyst").check();
  await p.getByRole("dialog").getByLabel(/Why add/).fill("Analysts prepare the monthly control report");
  await p.getByRole("dialog").getByRole("button", { name: "Ask for approval" }).click();
  await expect(t.getByRole("row", { name: /^Controls/ })).toContainText("Widening waits for approval");
  await expect(p.getByRole("button", { name: /^Withdraw: Let Risk Analyst export Controls/ })).toBeVisible(); // the requester may withdraw, never approve
  expect(s.errors).toEqual([]);
  await s.close();
});

/* Phase 3c-1: the tables that had no export (group A), and the company's step-up setting under Team & Rules › Export permissions: adding an
   export to the list applies at once; taking one off waits for a second company admin. */
test("group A: Commitments and the AI inventory export through the toolbar, with no step-up by default", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/commitments");
  const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export Commitments" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^demo-commitments-\d{8}T\d{6}Z\.csv$/);
  expect(readFileSync((await dl.path())!, "utf8").split("\r\n")[0]).toBe('"ID","Commitment","Detail","Status","Reviewed by"');
  await expect(p.getByRole("dialog", { name: "Confirm it's you" })).toHaveCount(0);
  await gotoModule(p, "/ws/ai");
  const [dl2] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export AI inventory" }).click()]);
  expect(readFileSync((await dl2.path())!, "utf8").split("\r\n")[0]).toMatch(/^"ID","System","Model","Provider"/);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("step-up setting: stricter applies at once; taking an export off waits until a second company admin approves", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  const go = async (path: string) => { await nextPush(p, path); await expect(heading(p)).toBeVisible(); }; // keeps the demonstration's in-memory state
  await gotoModule(p, "/ws/team");
  await p.getByRole("tab", { name: "Export permissions" }).click();
  const t = p.getByRole("table", { name: "Step-up before export" });
  await expect(t.getByRole("row", { name: /^Account inventory/ })).toContainText("Needed");
  // stricter: Commitments now asks for a step-up, at once
  await p.getByRole("button", { name: "Change step-up list" }).click();
  await p.getByRole("dialog").getByRole("checkbox", { name: /^Commitments/ }).check();
  await p.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(t.getByRole("row", { name: /^Commitments/ })).toContainText("Needed");
  // relaxing: a request; the account inventory still needs a step-up until a second company admin approves
  await p.getByRole("button", { name: "Change step-up list" }).click();
  await p.getByRole("dialog").getByRole("checkbox", { name: /^Account inventory/ }).uncheck();
  await p.getByRole("dialog").getByLabel(/Why take/).fill("Auditors download the inventory every week");
  await p.getByRole("dialog").getByRole("button", { name: "Ask for approval" }).click();
  await expect(p.getByText("Taking exports off waits for approval")).toBeVisible();
  await expect(t.getByRole("row", { name: /^Account inventory/ })).toContainText("Needed");
  await expect(p.getByRole("button", { name: /^Withdraw: No step-up for Account inventory/ })).toBeVisible(); // the requester may withdraw, never approve
  await expect(p.getByRole("button", { name: /^Approve: No step-up for Account inventory/ })).toHaveCount(0);
  await go("/ws/commitments");
  await p.getByRole("button", { name: "Export Commitments" }).click();
  await expect(p.getByRole("dialog", { name: "Confirm it's you" })).toBeVisible(); // the stricter setting already applies
  await p.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  // a second company admin approves: only then the account inventory exports without a step-up
  await switchTo(p, "Casey Morgan");
  await go("/ws/team");
  await p.getByRole("tab", { name: "Export permissions" }).click();
  await p.getByRole("button", { name: /^Approve: No step-up for Account inventory/ }).click();
  await p.getByRole("dialog").getByLabel(/Reason/).fill("Weekly download for the auditors, agreed");
  await p.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await confirmItsYou(p); // BP-029
  await expect(p.getByRole("table", { name: "Step-up before export" }).getByRole("row", { name: /^Account inventory/ })).toContainText("Not needed");
  await go("/ws/access");
  const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export Access grants" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^demo-access-\d{8}T\d{6}Z\.csv$/);
  await expect(p.getByRole("dialog", { name: "Confirm it's you" })).toHaveCount(0);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("group B: API keys export only after a fresh step-up, and never carry a key or its prefix", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/api");
  await p.getByRole("button", { name: "Export API keys" }).click();
  const dlg = p.getByRole("dialog", { name: "Confirm it's you" });
  await expect(dlg).toBeVisible();
  const code = (await p.locator(".demo-code-value").innerText()).trim();
  await p.getByLabel("Authentication code").fill(code);
  const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Confirm and export" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^demo-api-keys-\d{8}T\d{6}Z\.csv$/);
  const text = readFileSync((await dl.path())!, "utf8");
  expect(text.split("\r\n")[0]).toBe('"ID","Label","Scope","Created","Expires","Last used","Calls","Requested by","Status"');
  expect(text).toContain("Production read");
  expect(text).not.toMatch(/ak_(live|test)_/);
  expect(s.errors).toEqual([]);
  await s.close();
});

/* Phase 3c-1c (owner decision 1): an export holding a value that looks like a secret is refused and flagged for a company admin's review
   (Team & Rules › Export permissions › Flagged exports). The value is built at run time: a synthetic shape, never a real key. */
const FAKE_KEY = ["sk", "live", "Q1w2E3r4T5y6U7i8"].join("_");
async function importSecretContract(p: Page) {
  await p.getByRole("button", { name: "Import contract" }).click();
  await p.getByRole("dialog").getByLabel(/Contract name/).fill("Payments processor");
  await p.getByRole("dialog").getByLabel("Key commitment").fill(`Rotate key ${FAKE_KEY} yearly`);
  await p.getByRole("dialog").getByRole("button", { name: /^Import/ }).click();
  await expect(p.getByRole("table", { name: "Commitments", exact: true })).toContainText("Payments processor");
}

test("a flagged export is refused without showing the value; a second company admin allows it once; the requester's same export then works once", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  const go = async (path: string) => { await nextPush(p, path); await expect(heading(p)).toBeVisible(); }; // keeps the demonstration's in-memory state
  await gotoModule(p, "/ws/commitments");
  await importSecretContract(p);
  await p.getByRole("button", { name: "Export Commitments" }).click();
  const refused = p.getByRole("dialog", { name: "Export refused" });
  await expect(refused).toContainText(/Export refused: 1 value looks like a secret \(Detail in [^)]+\)\. Company admins have been asked to review it/);
  await expect(refused).toContainText("Refused: secret-looking values");
  await expect(refused).not.toContainText(FAKE_KEY);
  await refused.getByRole("button", { name: "OK" }).click();
  // the requester (a company admin) cannot decide their own flag
  await go("/ws/team/exports");
  const t = p.getByRole("table", { name: "Flagged exports" });
  await expect(t.getByRole("row", { name: /EXF-001/ })).toContainText("Waiting for review");
  await expect(t.getByRole("row", { name: /EXF-001/ })).toContainText("You asked for this export: another company admin decides.");
  await expect(t.getByRole("button", { name: "More actions for EXF-001" })).toHaveCount(0);
  // a second company admin allows it once
  await switchTo(p, "Casey Morgan");
  await go("/ws/team/exports");
  await expect(t).not.toContainText(FAKE_KEY);
  await t.getByRole("button", { name: "More actions for EXF-001" }).click();
  await p.getByRole("menuitem", { name: "Allow once: EXF-001" }).click();
  const dlg = p.getByRole("dialog", { name: "Allow once: EXF-001" });
  await expect(dlg).toContainText("within 24 hours");
  await dlg.getByLabel("Note (optional)").fill("Needed for the processor review");
  await dlg.getByRole("button", { name: "Allow once" }).click();
  await expect(t.getByRole("row", { name: /EXF-001/ })).toContainText("Allowed once");
  // the requester runs the same export: once, with the value as it is
  await switchTo(p, "Jordan Avery");
  await go("/ws/commitments");
  const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Export Commitments" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/^demo-commitments-\d{8}T\d{6}Z\.csv$/);
  expect(readFileSync((await dl.path())!, "utf8")).toContain(FAKE_KEY);
  await p.getByRole("button", { name: "Export Commitments" }).click(); // used up: refused again, for a new review
  await expect(p.getByRole("dialog", { name: "Export refused" })).toContainText("Company admins have been asked to review it");
  expect(s.errors).toEqual([]);
  await s.close();
});

test("a company-wide block refuses every flagged export at once, with no review", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  const go = async (path: string) => { await nextPush(p, path); await expect(heading(p)).toBeVisible(); };
  await gotoModule(p, "/ws/commitments");
  await importSecretContract(p);
  await p.getByRole("button", { name: "Export Commitments" }).click();
  await p.getByRole("dialog", { name: "Export refused" }).getByRole("button", { name: "OK" }).click();
  await switchTo(p, "Casey Morgan");
  await go("/ws/team/exports");
  const t = p.getByRole("table", { name: "Flagged exports" });
  await t.getByRole("button", { name: "More actions for EXF-001" }).click();
  await p.getByRole("menuitem", { name: "Block for the whole company: EXF-001" }).click();
  await p.getByRole("dialog", { name: "Block for the whole company: EXF-001" }).getByRole("button", { name: "Block for the whole company" }).click();
  await expect(p.getByTestId("export-company-block")).toContainText("Blocked");
  await expect(p.getByTestId("export-company-block").getByRole("button", { name: "Lift block" })).toBeVisible();
  // anyone's flagged export is now refused at once: this admin's too
  await go("/ws/commitments");
  await p.getByRole("button", { name: "Export Commitments" }).click();
  await expect(p.getByRole("dialog", { name: "Export refused" })).toContainText("blocked for the whole company, so it was refused without review");
  await p.getByRole("dialog", { name: "Export refused" }).getByRole("button", { name: "OK" }).click();
  await go("/ws/team/exports");
  await expect(t.getByRole("row", { name: /EXF-002/ })).toContainText("Blocked (company)");
  expect(s.errors).toEqual([]);
  await s.close();
});
