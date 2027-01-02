import { test, expect, type Locator, type Page } from "@playwright/test";
import { confirmItsYou, gotoModule, heading, nextPush, openAs, pathOf, switchTo } from "./helpers";

/* Incidents in the demonstration build: a report from My Work and its outcome, triage to closing with a second person, the breach decision by duty and by
   two people, a restricted incident, the notification rules, merging, and a phone. Seeded (src/data/seed.json): INC-6 reported by Sam Lee with
   personal data, so its deadline runs already, INC-5 reported by Priya Nair without, INC-4
   restricted and led by Casey Morgan, INC-3 led by Taylor Reed with a running deadline. Priya Nair is the demonstration's Privacy Officer. One session
   each, because the demonstration keeps its data in the tab. Synthetic people and incidents only. */
const next = (p: Page) => p.getByTestId("incident-next");
const marks = (p: Page) => p.locator("main .inc-marks");
const toast = (p: Page) => p.locator("#toast");
const ask = (p: Page, name: string | RegExp) => p.getByRole("dialog", { name });
const tab = async (p: Page, name: RegExp) => { await p.getByRole("tab", { name }).click(); await expect(p.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true"); };
const pick = async (d: Locator, label: string | RegExp, option: string | RegExp) => { await d.getByLabel(label).click(); await d.getByRole("option", { name: option }).click(); };
const open = async (p: Page, id: string, title: string, at = "incidents") => { await nextPush(p, `/ws/${at}/${id}`); await expect(heading(p)).toHaveText(title); };
/** Writes the text a dialog asks for, and sends it. */
const say = async (p: Page, dialog: string | RegExp, text: string, confirm: string) => { const d = ask(p, dialog); await d.getByRole("textbox").fill(text); await d.getByRole("button", { name: confirm, exact: true }).click(); await expect(d).toBeHidden(); };
const report = async (p: Page, title: string, what: string, personal = "Not known yet") => {
  await p.getByLabel("Title").fill(title); await p.getByRole("textbox", { name: "What happened" }).fill(what); await p.getByRole("radio", { name: personal, exact: true }).check();
};
const myReport = (p: Page, id: string) => p.getByTestId("my-tasks").getByRole("list", { name: "My requests" }).locator("li", { hasText: `Incident report ${id}:` });
/** Nothing a person reads is cut off: the texts that end in "..." when there is no room. */
const cut = (p: Page, css: string) => p.locator(css).evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1).map((e) => e.textContent));
const noSideScroll = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 && [...document.querySelectorAll<HTMLElement>("main#content .page")].every((e) => e.scrollWidth <= e.clientWidth + 1));

test("a member reports an incident from My Work; a Company Admin says it was none; the member reads that, and nothing about who handled it", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "employee"); const p = s.page; const title = "Strange caller asked for a password";
  await gotoModule(p, "/ws/work");
  await p.getByRole("button", { name: "Report an incident" }).click(); await expect(heading(p)).toHaveText("Report an incident");
  await p.getByRole("button", { name: "Send report" }).click(); // nothing typed: the form says what is missing and keeps the person on it
  await expect(p.locator("#rp-err")).toBeVisible(); await expect(p.getByLabel("Title")).toBeFocused();
  await report(p, title, "Somebody called, said they were from IT and asked for my password. I did not give it."); await p.getByRole("button", { name: "Send report" }).click();
  await p.waitForURL(/\/ws\/work\/INC-7$/); await expect(toast(p)).toContainText("Your report is INC-7");
  await expect(heading(p)).toHaveText(title); await expect(p.getByTestId("incident-receipt")).toContainText("Waiting to be looked at");
  await nextPush(p, "/ws/work"); await expect(myReport(p, "INC-7")).toContainText("Waiting to be looked at");

  await switchTo(p, "Jordan Avery");
  await p.getByRole("button", { name: /^Notifications, \d+\+? unread$/ }).click();
  await p.getByRole("dialog", { name: "Notifications" }).getByRole("button", { name: /A new incident was reported: INC-7/ }).click();
  await p.waitForURL(/\/ws\/incidents\/INC-7$/); await expect(marks(p)).toContainText("Reported");
  await p.getByRole("button", { name: "Not an incident" }).click(); const d = ask(p, "Not an incident");
  await d.getByRole("textbox").fill("Too short"); await d.getByRole("button", { name: "Record as not an incident" }).click(); await expect(d.getByRole("alert")).toContainText("at least 10 characters");
  await d.getByRole("textbox").fill("This was the planned phishing exercise of our own team."); await d.getByRole("button", { name: "Record as not an incident" }).click();
  await expect(d).toBeHidden(); await expect(p.getByTestId("incident-ended")).toContainText("This was not an incident."); await expect(next(p)).toHaveCount(0);

  await switchTo(p, "Priya Nair"); await nextPush(p, "/ws/work"); await expect(myReport(p, "INC-7")).toContainText("Not an incident");
  await myReport(p, "INC-7").getByRole("link").click(); await p.waitForURL(/\/ws\/work\/INC-7$/);
  await expect(p.getByTestId("incident-receipt")).toContainText("Not an incident");
  await expect(p.getByRole("main")).not.toContainText("Jordan Avery"); await expect(p.getByRole("main")).not.toContainText("phishing exercise");
  expect(s.errors).toEqual([]); await s.close();
});

test("a report with personal data shows its deadline before the triage, and a notice is recorded as sent then; its reporter reads nothing of it", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page; const title = "Contact list posted in a public channel";
  await gotoModule(p, "/ws/incidents"); const line = p.getByRole("table", { name: "Incidents" }).getByRole("row").filter({ hasText: title }); await expect(line).toContainText("Reported"); await expect(line).toContainText(/in 3\d h|UTC|left/);
  await line.getByText(title).click(); await expect(heading(p)).toHaveText(title); await expect(marks(p)).toContainText("Reported"); await expect(next(p)).toContainText("The first deadline is");
  await tab(p, /^Breach assessment/); await expect(p.getByRole("tabpanel")).toContainText("The deadlines already run: see Notifications.");
  await tab(p, /^Notifications/); const notice = p.getByTestId("incident-notice"); await expect(notice).toHaveCount(1); await expect(notice).toContainText("Nobody has started the triage yet. The time already runs"); await expect(p.getByRole("tabpanel")).toContainText("Your notification rules are checked again when triage starts and when the severity is set.");
  await notice.getByRole("button", { name: /^Record as sent: / }).click(); await p.getByRole("dialog").getByRole("button", { name: "Record as sent", exact: true }).click(); await expect(notice).toContainText("Recorded by Jordan Avery"); await expect(marks(p)).toContainText("Reported");
  await next(p).getByRole("button", { name: "Start triage" }).click(); await expect(marks(p)).toContainText("Triage"); await expect(notice).toHaveCount(1);
  await switchTo(p, "Sam Lee"); await open(p, "INC-6", title, "work"); await expect(p.getByTestId("incident-receipt")).toContainText("Being handled"); await expect(p.getByRole("main")).not.toContainText(/deadline|notice to|customers were|recorded as sent/i);
  expect(s.errors).toEqual([]); await s.close();
});

test("triage to closing: each step on the record, a notice recorded as sent, and a second person who never led it closes it", async ({ browser }, ti) => {
  test.setTimeout(180_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page; const title = "Status page was down for an hour";
  await gotoModule(p, "/ws/incidents"); await p.getByRole("table", { name: "Incidents" }).getByText(title).click(); await expect(heading(p)).toHaveText(title);
  // before triage nothing is counted or decided yet, and the page says so instead of "none applies"
  await tab(p, /^Notifications/); await expect(p.getByRole("tabpanel")).toContainText("Your rules are checked when triage starts. The time already runs from when you became aware."); await tab(p, /^Details/);
  await next(p).getByRole("button", { name: "Start triage" }).press("Enter"); await expect(marks(p)).toContainText("Triage");
  await expect(p.locator("#inc-next-h")).toBeFocused(); // the button is gone: the keyboard goes on from the next step, not from the top of the page
  await expect(next(p)).toContainText("Set a severity."); await expect(next(p).getByRole("button", { name: "Start investigation" })).toHaveCount(0);
  await next(p).getByRole("button", { name: "Fill in the details" }).click(); const det = ask(p, "Edit INC-5");
  await pick(det, "Severity", "High"); await pick(det, "Type", "Service outage"); await det.getByRole("button", { name: "Save details" }).click(); await expect(det).toBeHidden();
  await next(p).getByRole("button", { name: "Choose a lead" }).click(); const lead = ask(p, "Set the lead");
  await pick(lead, "Lead", "Owen Hart"); await lead.getByRole("button", { name: "Set the lead" }).click(); await expect(lead).toBeHidden(); await expect(toast(p)).toContainText("Owen Hart now leads INC-5");
  await next(p).getByRole("button", { name: "Start investigation" }).click(); await expect(marks(p)).toContainText("Investigating");
  await next(p).getByRole("button", { name: "Mark as contained" }).click(); await say(p, "Mark as contained", "The provider moved the page to another server.", "Mark as contained");
  await next(p).getByRole("button", { name: "Mark as recovered" }).click(); await say(p, "Mark as recovered", "The page loads again and is being watched.", "Mark as recovered");
  await next(p).getByRole("button", { name: "Start review" }).click(); await expect(marks(p)).toContainText("In review");
  // what is missing is listed, and nobody can ask to close before it is done
  await tab(p, /^Review/); const closing = p.getByTestId("incident-closing"); await expect(closing).toContainText("Describe the impact."); await expect(closing).toContainText('Record the notice "Customer breach notice" as sent');
  await expect(p.getByRole("button", { name: "Ask to close" })).toHaveCount(0);
  await p.getByLabel("Impact").fill("Nobody could read the status page for an hour."); await p.getByLabel("Root cause").fill("The page ran on one server only."); await p.getByLabel("What you learned").fill("Keep the status page apart from the product.");
  await p.getByRole("button", { name: "Save the review" }).click(); await expect(toast(p)).toContainText("Review saved"); await expect(closing).not.toContainText("Describe the impact.");
  await p.getByRole("button", { name: "Create an action" }).click(); const act = ask(p, "Create an action");
  await act.getByLabel("What has to be done").fill("Run the status page on two servers"); await act.getByRole("button", { name: "Create the action" }).click(); await expect(act).toBeHidden();
  await expect(p.getByRole("list", { name: "Actions" })).toContainText("Run the status page on two servers");
  await tab(p, /^Notifications/); const notice = p.getByTestId("incident-notice"); await expect(notice).toHaveCount(1); await expect(notice).toContainText("Customer breach notice");
  await notice.getByRole("button", { name: /^Record as sent/ }).click(); const sent = ask(p, /^Sent: /); await expect(sent).toContainText("Selvara does not send notices."); await pick(sent, /^How/, "Email");
  await sent.getByRole("button", { name: "Record as sent" }).click(); await expect(sent).toBeHidden(); await expect(notice).toContainText("Recorded by Jordan Avery"); await expect(p.locator("#inc-next-h")).toBeFocused();
  const askToClose = async () => { await next(p).getByRole("button", { name: "Ask to close" }).click(); await say(p, "Ask to close INC-5", "The page is back and customers were told.", "Ask to close"); };
  await askToClose();
  // rejected: the dialog says where the reason is kept, and the incident is open again
  await switchTo(p, "Casey Morgan"); await open(p, "INC-5", title); await tab(p, /^Review/); await p.getByTestId("incident-request").getByRole("button", { name: "Reject" }).click();
  await expect(ask(p, /^Reject: /)).toContainText("Your reason is kept on the incident."); await say(p, /^Reject: /, "Say which customers were told.", "Reject"); await expect(p.getByTestId("incident-request")).toHaveCount(0);
  await switchTo(p, "Jordan Avery"); await open(p, "INC-5", title); await tab(p, /^Timeline/); await expect(p.getByRole("list", { name: "Timeline, newest first" })).toContainText("Say which customers were told."); await askToClose();
  // while the request waits the record is frozen, and neither who asked nor who led it can decide
  await tab(p, /^Review/); const req = p.getByTestId("incident-request"); await expect(req).toContainText("You asked for this, so somebody else decides."); await expect(req.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await switchTo(p, "Owen Hart"); await open(p, "INC-5", title); await tab(p, /^Review/);
  await expect(req).toContainText("Segregation of duties"); await expect(req.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await switchTo(p, "Casey Morgan"); await open(p, "INC-5", title); await next(p).getByRole("button", { name: "Decide" }).click();
  await req.getByRole("button", { name: "Approve" }).click(); await say(p, /^Approve: /, "I read the review and checked the notice.", "Approve");
  await expect(p.getByTestId("incident-ended")).toContainText("This incident is closed."); await expect(marks(p)).toContainText("Closed");
  await tab(p, /^Timeline/); await expect(p.getByRole("list", { name: "Timeline, newest first" }).getByRole("listitem").first()).toContainText("Closed: Resolved."); await expect(p.getByLabel("Note", { exact: true })).toHaveCount(0);
  await switchTo(p, "Priya Nair"); await nextPush(p, "/ws/work"); await expect(myReport(p, "INC-5")).toContainText("Resolved");
  expect(s.errors).toEqual([]); await s.close();
});

test("the Privacy Officer decides the breach question from My Work; the lead cannot; the notice that waited becomes due", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "owner2"); const p = s.page; const title = "Laptop with customer files left on a train"; const box = p.getByTestId("incident-decision");
  await gotoModule(p, "/ws/incidents/INC-3"); await tab(p, /^Breach assessment/);
  await expect(box).toContainText("Needed"); await expect(box).toContainText("Segregation of duties"); await expect(box.getByRole("button", { name: "Decide", exact: true })).toHaveCount(0);
  await tab(p, /^Notifications/); await expect(p.getByTestId("incident-notice")).toContainText("The breach decision is still missing.");
  await switchTo(p, "Priya Nair"); await nextPush(p, "/ws/work");
  await p.getByTestId("my-tasks").locator("li", { hasText: "Decide whether INC-3" }).getByRole("button", { name: /^Open decision/ }).click();
  await p.waitForURL(/\/ws\/work\/INC-3$/); await expect(heading(p)).toHaveText(title);
  await next(p).getByRole("button", { name: "Decide the breach question" }).click(); await box.getByRole("button", { name: "Decide", exact: true }).click();
  const d = ask(p, "Breach decision"); await d.getByRole("button", { name: "Record the decision" }).click(); await expect(d.getByRole("alert")).toContainText("Say whether this is a personal data breach.");
  await d.getByRole("radio", { name: "Yes, it is a personal data breach" }).check(); await d.getByRole("checkbox", { name: "Customers" }).check(); await expect(d.getByRole("status")).toContainText("Tell customers.");
  await d.getByLabel("Your reasons").fill("The export with contact details was on the laptop, and nobody knows who has it now."); await d.getByRole("button", { name: "Record the decision" }).click();
  await confirmItsYou(p); await expect(d).toBeHidden(); await expect(toast(p)).toContainText("Decision recorded");
  await expect(p.locator("#inc-next-h")).toBeFocused();
  await expect(box).toContainText("Decided"); await expect(p.getByRole("list", { name: "Decisions, newest first" })).toContainText("Decided by Priya Nair as Privacy Officer");
  await tab(p, /^Notifications/); await expect(p.getByTestId("incident-notice")).not.toContainText("still missing");
  expect((await p.getByTestId("incident-notice").innerText()).split("The breach decision asks for this notice.")).toHaveLength(2); // said once
  await switchTo(p, "Jordan Avery"); await open(p, "INC-3", title); await tab(p, /^Notifications/); await expect(p.getByTestId("incident-notice")).toContainText("Only a new decision changes that.");
  expect((await p.getByTestId("incident-notice").innerText()).split("The breach decision asks for this notice.")).toHaveLength(2); await switchTo(p, "Priya Nair");
  await switchTo(p, "Jordan Avery"); await nextPush(p, "/ws/incidents/decisions"); await expect(heading(p)).toHaveText("Breach decisions");
  await expect(p.getByRole("table", { name: "Breach decisions" }).locator("tbody tr").first()).toContainText("INC-3");
  expect(s.errors).toEqual([]); await s.close();
});

test("with the setting for two people a decision counts once a second Company Admin confirms it, and asking for less needs a second admin", async ({ browser }, ti) => {
  test.setTimeout(150_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page; const title = "Laptop with customer files left on a train"; const box = p.getByTestId("incident-decision");
  const change = async (to: RegExp, why: string) => { await p.getByRole("button", { name: "Change who decides" }).click(); const d = ask(p, "Who decides a breach"); await pick(d, "Who decides", to); await d.getByRole("textbox").fill(why); await d.getByRole("button", { name: "Change", exact: true }).click(); await expect(d).toBeHidden(); };
  await gotoModule(p, "/ws/incidents/rules"); const who = p.getByRole("region", { name: "Who decides a breach" });
  await change(/^Two people/, "Two people look at every decision from now on."); await expect(who).toContainText("Setting: Two people"); // stricter: at once
  await switchTo(p, "Priya Nair"); await open(p, "INC-3", title, "work"); await tab(p, /^Breach assessment/); await box.getByRole("button", { name: "Decide", exact: true }).click();
  const d = ask(p, "Breach decision"); await expect(d).toContainText("once a second Company Admin has confirmed it"); await d.getByRole("radio", { name: "No, it is not" }).check();
  await d.getByLabel("Your reasons").fill("The disk is encrypted and the laptop was locked, so nobody could read the files."); await d.getByRole("button", { name: "Record the decision" }).click();
  await confirmItsYou(p); await expect(d).toBeHidden(); await expect(box).toContainText("Waiting for confirmation"); await expect(p.getByText("No decision yet")).toBeVisible();
  await expect(p.getByTestId("incident-request").getByRole("button", { name: "Approve" })).toHaveCount(0);
  await switchTo(p, "Jordan Avery"); await open(p, "INC-3", title); await tab(p, /^Breach assessment/);
  await p.getByTestId("incident-request").getByRole("button", { name: "Approve" }).click(); const ok = ask(p, /^Approve: /);
  await ok.getByRole("textbox").fill("I checked the encryption record of this laptop."); await ok.getByRole("button", { name: "Approve", exact: true }).click(); await confirmItsYou(p); await expect(ok).toBeHidden();
  await expect(box).toContainText("Decided"); await expect(p.getByRole("list", { name: "Decisions, newest first" })).toContainText("Confirmed by Jordan Avery");
  await tab(p, /^Notifications/); await expect(p.getByTestId("incident-notice")).toContainText("Not needed");
  // back to one person: it waits for the other admin, and the setting in force stays meanwhile
  await nextPush(p, "/ws/incidents/rules"); await change(/^Any other Company Admin/, "One person decides, because we are a small team."); await expect(who).toContainText("Waiting for confirmation"); await expect(who).toContainText("Setting: Two people"); await expect(who.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await switchTo(p, "Casey Morgan"); await nextPush(p, "/ws/incidents/rules"); await who.getByRole("button", { name: "Approve" }).click(); const a = ask(p, /^Approve: /);
  await a.getByRole("textbox").fill("Agreed with the whole management team."); await a.getByRole("button", { name: "Approve", exact: true }).click(); await confirmItsYou(p); await expect(who).toContainText("Setting: Any other Company Admin");
  expect(s.errors).toEqual([]); await s.close();
});

test("a restricted incident does not exist for a Process Owner: not in the list, and its address says the same as one that was never there", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "owner"); const p = s.page; const secret = "Unusual sign-ins to a payroll folder";
  await gotoModule(p, "/ws/incidents"); await expect(p.getByRole("table", { name: "Incidents" })).toContainText("INC-3"); await expect(p.getByRole("main")).not.toContainText(secret); await expect(p.getByRole("main")).not.toContainText("INC-4");
  const said: string[] = [];
  for (const id of ["INC-4", "INC-999"]) for (const at of ["incidents", "work"]) { await gotoModule(p, `/ws/${at}/${id}`); await expect(heading(p)).toHaveText("Incident not found"); await expect(p.getByRole("main")).not.toContainText(secret); said.push((await p.locator("main .empty").innerText()).replace(id, "INC-n")); }
  expect(new Set(said).size).toBe(1);
  // who reported it reads the receipt only, a Company Admin and the people named on it read the record
  await switchTo(p, "Sam Lee"); await open(p, "INC-4", secret, "work"); await expect(p.getByTestId("incident-receipt")).toContainText("Being handled"); await expect(p.getByRole("main")).not.toContainText("Casey Morgan");
  await switchTo(p, "Jordan Avery"); await open(p, "INC-4", secret); await expect(marks(p)).toContainText("Restricted");
  await switchTo(p, "Priya Nair"); await nextPush(p, "/ws/work/INC-4"); await expect(heading(p)).toHaveText(secret); await expect(marks(p)).toContainText("Restricted");
  expect(s.errors).toEqual([]); await s.close();
});

test("an example becomes a rule once another Company Admin confirmed it, and the next incident gets its notice", async ({ browser }, ti) => {
  test.setTimeout(150_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/incidents/rules"); const example = p.getByRole("region", { name: "EU GDPR: tell the supervisory authority" }); const name = "EU GDPR: tell the supervisory authority";
  await example.getByRole("button", { name: /^Use this example/ }).click(); const d = ask(p, "New notification rule"); await expect(d).toContainText("Have your legal team check it before you use it."); await expect(d.getByLabel("Hours after you became aware")).toHaveValue("72");
  await d.getByRole("button", { name: "Save as draft" }).click(); await expect(d).toBeHidden();
  const rule = p.getByTestId("incident-rule").filter({ hasText: name }); await expect(rule).toContainText("Draft");
  await rule.getByRole("button", { name: /^Send for confirmation/ }).click(); await ask(p, "Send for confirmation").getByRole("button", { name: "Send", exact: true }).click();
  await expect(rule).toContainText("Waiting for confirmation"); await expect(rule.getByRole("button", { name: "Approve" })).toHaveCount(0); await expect(rule).toContainText("somebody else decides");
  await switchTo(p, "Casey Morgan"); await nextPush(p, "/ws/incidents/rules"); await rule.getByRole("button", { name: "Approve" }).click(); const ok = ask(p, /^Approve: /);
  await ok.getByRole("textbox").fill("Our legal team checked this rule."); await ok.getByRole("button", { name: "Approve", exact: true }).click(); await confirmItsYou(p); await expect(ok).toBeHidden(); await expect(rule).toContainText("In force");
  await nextPush(p, "/ws/incidents/new"); await expect(heading(p)).toHaveText("New incident"); await report(p, "Mailbox opened by a stranger", "A forwarding rule nobody made was found in a shared mailbox.");
  await p.getByRole("button", { name: "Create incident" }).click(); await p.waitForURL(/\/ws\/incidents\/INC-7$/); await next(p).getByRole("button", { name: "Start triage" }).click(); await expect(marks(p)).toContainText("Triage");
  await tab(p, /^Notifications/); const mine = p.getByTestId("incident-notice").filter({ hasText: name }); await expect(mine).toContainText("72 hours after you became aware"); await expect(mine).toContainText("Waiting for decision");
  expect(s.errors).toEqual([]); await s.close();
});

test("merging ends one incident in another; its reporter hears that it is handled, not with which one", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/incidents/INC-5"); await p.getByRole("button", { name: "Merge" }).click(); const d = ask(p, "Merge INC-5");
  await d.getByLabel("Why are they the same?").fill("Both reports are about the same evening."); await d.getByLabel("Merge into").fill("INC-999"); await d.getByRole("button", { name: "Merge", exact: true }).click();
  await expect(d.getByRole("alert")).toBeVisible(); await expect(d.getByLabel("Why are they the same?")).toHaveValue("Both reports are about the same evening."); // refused: what was typed stays
  await d.getByLabel("Merge into").fill("inc-3"); await d.getByRole("button", { name: "Merge", exact: true }).click(); await expect(d).toBeHidden();
  await expect(marks(p)).toContainText("Merged"); await expect(p.getByTestId("incident-ended")).toContainText("merged into another one");
  await p.getByRole("main").getByRole("link", { name: "INC-3" }).click(); await p.waitForURL(/\/INC-3$/); await tab(p, /^Timeline/);
  await expect(p.getByRole("list", { name: "Timeline, newest first" })).toContainText("INC-5 was merged into this incident.");
  await switchTo(p, "Priya Nair"); await nextPush(p, "/ws/work"); await expect(myReport(p, "INC-5")).toContainText("Handled with another report"); await expect(myReport(p, "INC-5")).not.toContainText("INC-3");
  expect(s.errors).toEqual([]); await s.close();
});

test("text typed while a note or the assessment is being saved stays, and so does text on another tab", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin"); const p = s.page;
  await gotoModule(p, "/ws/incidents/INC-3");
  /** Saves, and types on in the same moment, before the answer is there. */
  const saveAndType = (button: string, field: string, text: string) => p.evaluate(([b, f, t]) => {
    const el = document.getElementById(f) as HTMLTextAreaElement; [...document.querySelectorAll<HTMLButtonElement>("main button")].find((x) => x.textContent?.trim() === b)!.click();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, t); el.dispatchEvent(new Event("input", { bubbles: true }));
  }, [button, field, text] as const);
  await tab(p, /^Timeline/); await p.getByLabel("Note", { exact: true }).fill("The train company was called."); await saveAndType("Add note", "it-note", "The train company was called. They call back tomorrow.");
  await expect(p.getByRole("list", { name: "Timeline, newest first" }).getByRole("listitem").first()).toContainText("The train company was called."); await expect(p.getByLabel("Note", { exact: true })).toHaveValue("The train company was called. They call back tomorrow.");
  await tab(p, /^Breach assessment/); const people = p.getByLabel("Whose data it is"); await people.fill("Contact persons"); await saveAndType("Save the assessment", "ba-people", "Contact persons of four customers");
  await expect(toast(p)).toContainText("Assessment saved"); await expect(people).toHaveValue("Contact persons of four customers"); await expect(p.getByText("Not saved yet.")).toBeVisible();
  await p.getByRole("button", { name: "Save the assessment" }).click(); await expect(p.getByText("Nothing to save.")).toBeVisible(); await expect(people).toHaveValue("Contact persons of four customers");
  await tab(p, /^Timeline/); await expect(p.getByLabel("Note", { exact: true })).toHaveValue("The train company was called. They call back tomorrow.");
  expect(s.errors).toEqual([]); await s.close();
});

test("on a phone: reporting, the list, the record with every tab, a dialog and the rules fit, and a report can be sent", async ({ browser }, ti) => {
  test.setTimeout(120_000);
  const s = await openAs(browser, ti, "admin", { width: 390, height: 844 }); const p = s.page;
  for (const path of ["/ws/incidents", "/ws/incidents/rules", "/ws/incidents/decisions", "/ws/incidents/INC-2"]) { await gotoModule(p, path); expect(await noSideScroll(p), path).toBe(true); }
  await gotoModule(p, "/ws/incidents"); expect(await cut(p, "main .kpi-cap, main .inc-sev, main .kpi-head")).toEqual([]);
  await expect(p.locator("main .inc-due").first()).toBeAttached(); const sev = await p.locator("main .inc-sev, main .inc-due").evaluateAll((all) => all.filter((e) => { const c = e.closest("td")!; return e.getBoundingClientRect().right > c.getBoundingClientRect().right + 1 || [...e.querySelectorAll("*")].some((k) => k.getBoundingClientRect().right > c.getBoundingClientRect().right); }).map((e) => e.textContent)); expect(sev).toEqual([]);
  await gotoModule(p, "/ws/incidents/INC-2"); for (const t of [/^Timeline/, /^Breach assessment/, /^Notifications/, /^Review/, /^Activity/, /^Details/]) { await tab(p, t); expect(await noSideScroll(p), String(t)).toBe(true); }
  await p.getByRole("button", { name: "Name somebody" }).click(); const box = (await ask(p, "Name somebody").boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390); await p.keyboard.press("Escape");
  await gotoModule(p, "/ws/work/report-incident"); expect(await noSideScroll(p)).toBe(true);
  await report(p, "Lost badge", "I lost my entrance badge on the way to work this morning.", "No"); await p.getByRole("button", { name: "Send report" }).click();
  await expect.poll(() => pathOf(p)).toBe("/ws/work/INC-7"); await expect(heading(p)).toHaveText("Lost badge"); expect(await noSideScroll(p)).toBe(true);
  await switchTo(p, "Priya Nair"); await nextPush(p, "/ws/work/INC-5"); await expect(heading(p)).toHaveText("Status page was down for an hour"); expect(await cut(p, "main h1")).toEqual([]);
  expect(s.errors).toEqual([]); await s.close();
});
