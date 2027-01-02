import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import type { IncidentView } from "@/lib/incidentApi";
import { ApiServer, confirmItsYou, settle } from "./apiServer";
import { still } from "../still";

/* Incidents in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins (apiServer.ts): an incident
   from its report in My Work to its closure, with people who do not have the module as its reporter, its lead and somebody named on it; and the company's
   setting for who decides a breach, chosen in Team & Rules > Governance, with the decision of two people it asks for. Every rule is tested in
   tests/unit/incident-*.test.ts, and the database in tests/db/incidents-store.test.ts. Synthetic people and company only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const SLOW = { timeout: 30_000 };
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
/** A page signed in as `cookie`, opened on `to` through the app's own navigation (as a click does); console errors are collected. */
async function as(browser: Browser, api: ApiServer, cookie: string, to: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie);
  await page.goto("/ws/work"); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  if (to !== "/ws/work") await push(page, to);
  return { page, errors, close: async () => { expect(errors).toEqual([]); await ctx.close(); } };
}
const accessible = async (p: Page) => {
  await still(p); const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`)).toEqual([]);
};
const ok = async (api: ApiServer, method: string, path: string, body: Record<string, unknown>, cookie: string) => {
  const r = await api.call(method, path, body, cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body as Record<string, unknown>;
};
const view = async (api: ApiServer, id: string, cookie: string) => (await ok(api, "GET", `ws/incidents/${id}`, {}, cookie)) as unknown as IncidentView;
const tab = (p: Page, name: string) => p.getByRole("tablist", { name: "Incident" }).getByRole("tab", { name }).click();
const said = (p: Page, text: string | RegExp) => expect(p.locator("#toast")).toContainText(text, SLOW);
const choose = async (p: Page, id: string, name: string) => { await p.locator(`#${id}`).click(); await p.getByRole("option", { name, exact: true }).click(); };
/** The dialog that asks for one text or one person: fills it and confirms. */
async function answer(p: Page, title: string, confirm: string, f: { text?: string; person?: string } = {}) {
  const dlg = p.getByRole("dialog", { name: title }); await expect(dlg).toBeVisible(SLOW);
  if (f.person) await choose(p, "rd-pick", f.person); if (f.text) await dlg.locator("#rd-text").fill(f.text);
  await dlg.getByRole("button", { name: confirm, exact: true }).click();
}
/** An incident that is investigated, through the routes: reported by `by`, led by `lead`. */
async function investigated(api: ApiServer, by: string, admin: string, lead: string, personalData = "yes") {
  const id = (await ok(api, "POST", "ws/incident-reports", { title: "File sent to the wrong person", description: "A synthetic customer list went to another customer.", personalData }, by)).id as string;
  await ok(api, "POST", `ws/incidents/${id}/move`, { to: "Triage" }, admin); await ok(api, "POST", `ws/incidents/${id}/details`, { severity: "Medium", type: "Data sent to the wrong person" }, admin);
  await ok(api, "POST", `ws/incidents/${id}/lead`, { memberId: lead }, admin); await ok(api, "POST", `ws/incidents/${id}/move`, { to: "Investigating" }, admin); return id;
}

test("an incident from the report to the closure, led and helped by people without the module", async ({ browser, baseURL }) => {
  test.setTimeout(420_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"), casey = await api.member("casey@northwind.example", "admin", "Casey Morgan"), owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const lee = await api.member("lee@northwind.example", "analyst", "Lee Park"), priya = await api.member("priya@northwind.example", "employee", "Priya Nair"), kit = await api.member("kit@northwind.example", "employee", "Kit Lowe");
  const ID = "INC-1", TITLE = "Laptop left on a train", WORK = `/ws/work/${ID}`;

  // Priya, a Member, reports it from My Work and reads her receipt
  const p = await as(browser, api, priya.cookie, "/ws/work"); await expect(p.page.getByRole("navigation").getByRole("link", { name: "Incidents", exact: true })).toHaveCount(0);
  await p.page.getByRole("button", { name: "Report an incident" }).click(); await expect(p.page.getByRole("heading", { level: 1, name: "Report an incident" })).toBeVisible(SLOW);
  await p.page.getByRole("button", { name: "Send report" }).click(); await expect(p.page.getByText("A title is required (at least 3 characters).")).toBeVisible(); await expect(p.page.locator("#rp-title")).toBeFocused();
  await p.page.locator("#rp-title").fill(TITLE); await p.page.locator("#rp-desc").fill("A synthetic work laptop stayed on the 08:10 train."); await accessible(p.page);
  await p.page.getByRole("button", { name: "Send report" }).click(); await expect(p.page).toHaveURL(new RegExp(`${WORK}$`), SLOW);
  const receipt = p.page.getByTestId("incident-receipt"); await expect(receipt).toContainText("Waiting to be looked at", SLOW); await expect(p.page.getByRole("tablist", { name: "Incident" })).toHaveCount(0); await p.close();

  // Jordan finds it in the list, and triages it: severity, type, a lead and somebody who helps, neither of whom has the module
  const j = await as(browser, api, jordan.cookie, "/ws/incidents"); const table = j.page.getByRole("table", { name: "Incidents" }); await expect(table.getByText(TITLE)).toBeVisible(SLOW); await accessible(j.page);
  await table.getByText(TITLE).click(); await expect(j.page).toHaveURL(new RegExp(`/ws/incidents/${ID}$`), SLOW); const next = j.page.getByTestId("incident-next");
  await next.getByRole("button", { name: "Start triage" }).click(); await said(j.page, `${ID} is now Triage`); await expect(next).toContainText("Set a severity."); await expect(next.getByRole("button", { name: "Start investigation" })).toHaveCount(0);
  await next.getByRole("button", { name: "Fill in the details" }).click(); await choose(j.page, "id-sev", "High"); await choose(j.page, "id-type", "Lost or stolen device"); await j.page.getByRole("dialog").getByRole("button", { name: "Save details" }).click(); await said(j.page, "Details saved");
  await next.getByRole("button", { name: "Choose a lead" }).click(); await answer(j.page, "Set the lead", "Set the lead", { person: "Lee Park" }); await said(j.page, `Lee Park now leads ${ID}`);
  await j.page.getByRole("button", { name: "Name somebody" }).click(); await answer(j.page, "Name somebody", "Name them", { person: "Kit Lowe" }); await said(j.page, `Kit Lowe can now see ${ID}`);
  await next.getByRole("button", { name: "Start investigation" }).click(); await said(j.page, `${ID} is now Investigating`); await accessible(j.page); await j.close();

  // Kit, named on it, reads it under My Work, adds a note and helps with the assessment; the steps belong to others
  const k = await as(browser, api, kit.cookie, WORK); await expect(k.page.getByRole("heading", { level: 1, name: TITLE })).toBeVisible(SLOW); await expect(k.page.getByTestId("incident-next")).toContainText("Only the incident's lead, a Company Admin or a Process Owner can do this.");
  for (const name of ["Mark as contained", "Edit details", "Change the lead", "Name somebody"]) await expect(k.page.getByRole("button", { name })).toHaveCount(0);
  await tab(k.page, "Timeline"); await k.page.getByLabel("Note", { exact: true }).fill("The train company holds lost property for a week."); await k.page.getByRole("button", { name: "Add note" }).click(); await said(k.page, "Note added");
  await tab(k.page, "Breach assessment"); await k.page.locator("#ba-dataKinds").fill("Names and work addresses"); await k.page.getByRole("button", { name: "Save the assessment" }).click(); await said(k.page, "Assessment saved"); await accessible(k.page); await k.close();
  // and somebody who is not named finds nothing there
  const o = await as(browser, api, priya.cookie, "/ws/work"); await expect(o.page.getByRole("list", { name: "My requests" })).toContainText("Being handled", SLOW); await o.page.getByRole("link", { name: `Incident report ${ID}: ${TITLE}` }).click(); await expect(o.page.getByTestId("incident-receipt")).toContainText("Being handled", SLOW); await expect(o.page.locator("main#content")).not.toContainText(/Lee Park|Jordan|Kit Lowe|High/);

  // Lee leads it from My Work: every step to the review. Lee does not decide whether it is a breach
  const l = await as(browser, api, lee.cookie, WORK); const step = l.page.getByTestId("incident-next"); await expect(step).toContainText("A breach decision is needed.", SLOW);
  await step.getByRole("button", { name: "Mark as contained" }).click(); await answer(l.page, "Mark as contained", "Mark as contained", { text: "The laptop was locked from afar." }); await said(l.page, `${ID} is now Contained`);
  await step.getByRole("button", { name: "Mark as recovered" }).click(); await answer(l.page, "Mark as recovered", "Mark as recovered", { text: "A new laptop was issued the same day." }); await said(l.page, `${ID} is now Recovered`);
  await step.getByRole("button", { name: "Start review" }).click(); await said(l.page, `${ID} is now In review`);
  await tab(l.page, "Breach assessment"); const decision = l.page.getByTestId("incident-decision"); await expect(decision.getByRole("button", { name: "Decide", exact: true })).toHaveCount(0); await expect(decision).toContainText("Segregation of duties: you lead this incident, so somebody else decides whether it is a breach.");
  await tab(l.page, "Review"); for (const [id, text] of [["impact", "One laptop was away for two hours."], ["rootCause", "The bag was not checked on leaving."], ["lessons", "Check the seat before you leave."], ["noActionsWhy", "The reminder was sent to everybody."]]) await l.page.locator(`#rv-${id}`).fill(text);
  await l.page.getByRole("button", { name: "Save the review" }).click(); await said(l.page, "Review saved"); const closing = l.page.getByTestId("incident-closing"); await expect(closing).toContainText("A breach decision is needed"); await expect(closing.getByRole("button", { name: "Ask to close" })).toHaveCount(0);

  // Casey decides as Compliance Lead, a duty a Company Admin has by the plan, because nobody is Privacy Officer; after confirming that it is Casey
  const c = await as(browser, api, casey.cookie, "/ws/work"); const task = c.page.getByRole("list", { name: "Open tasks" }).getByRole("listitem").filter({ hasText: ID }).filter({ has: c.page.getByRole("button", { name: "Open decision" }) }); await task.getByRole("button", { name: "Open decision" }).click(SLOW); await expect(c.page).toHaveURL(new RegExp(`/ws/incidents/${ID}$`), SLOW);
  await tab(c.page, "Breach assessment"); await c.page.getByTestId("incident-decision").getByRole("button", { name: "Decide", exact: true }).click(); const dlg = c.page.getByRole("dialog", { name: "Breach decision" }); await dlg.getByRole("radio", { name: "Yes, it is a personal data breach" }).check(); await dlg.getByRole("checkbox", { name: "Customers" }).check();
  await expect(dlg.getByText("Your decision: A personal data breach. Tell customers.")).toBeVisible(); await dlg.locator("#ib-why").fill("The disk held synthetic customer names and was not encrypted."); await accessible(c.page); await dlg.getByRole("button", { name: "Record the decision" }).click();
  await confirmItsYou(c.page, api, "casey@northwind.example", c.errors); await said(c.page, "Decision recorded"); await expect(c.page.getByRole("list", { name: "Decisions, newest first" })).toContainText(/Decided by Casey Morgan as Compliance Lead.*No active member holds the Privacy Officer duty/, SLOW); await c.close();

  // Lee records the customer notice as sent, and asks to close; nothing changes while that waits
  await l.page.reload(); await settle(l.page); await push(l.page, WORK); await tab(l.page, "Notifications"); const notice = l.page.getByTestId("incident-notice"); await expect(notice).toContainText("The breach decision asks for this notice.", SLOW);
  await notice.getByRole("button", { name: /^Record as sent: / }).click(); await l.page.locator("#is-ref").fill("CASE-2027-01"); await l.page.getByRole("dialog").getByRole("button", { name: "Record as sent", exact: true }).click(); await said(l.page, "Recorded as sent"); await expect(notice).toContainText("reference CASE-2027-01");
  await step.getByRole("button", { name: "Ask to close" }).click(); await l.page.locator("#ic-text").fill("The laptop came back and nobody had opened it."); await l.page.getByRole("dialog", { name: `Ask to close ${ID}` }).getByRole("button", { name: "Ask to close" }).click(); await said(l.page, "Sent to a second person to approve");
  await tab(l.page, "Review"); const request = (x: Page) => x.getByTestId("incident-request"); await expect(request(l.page)).toContainText("You asked for this, so somebody else decides."); await expect(request(l.page).getByRole("button", { name: "Approve" })).toHaveCount(0); await expect(l.page.getByRole("button", { name: "Save the review" })).toHaveCount(0); await accessible(l.page); await l.close();

  // Owen, a Process Owner, approves it: an ordinary decision, with a reason
  const w = await as(browser, api, owen.cookie, `/ws/incidents/${ID}`); await w.page.getByTestId("incident-next").getByRole("button", { name: "Decide", exact: true }).click(SLOW); await request(w.page).getByRole("button", { name: "Approve" }).click(); await answer(w.page, `Approve: Close ${ID}`, "Approve", { text: "Checked the record and agreed." }); await said(w.page, "Approved");
  await expect(w.page.getByTestId("incident-ended")).toContainText("This incident is closed.", SLOW); await w.close();
  const end = await view(api, ID, jordan.cookie); expect(end).toMatchObject({ status: "Closed", closedBy: "Owen Hart", outcomeKind: "Resolved", lead: "Lee Park", gaps: [] });

  // and Priya reads how it ended, with no name of anybody who handled it
  await o.page.reload(); await settle(o.page); await push(o.page, WORK); await expect(o.page.getByTestId("incident-receipt")).toContainText("Resolved", SLOW); await expect(o.page.locator("main#content")).not.toContainText(/Lee Park|Owen|Casey|customer/); await o.close();
  expect(JSON.stringify(api.store.auditLog)).not.toContain(TITLE); expect(api.failures).toEqual([]);
});

test("a report with personal data has its deadline at once; the notice can be recorded as sent before the triage", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"), priya = await api.member("priya@northwind.example", "employee", "Priya Nair"); const ID = "INC-1", TITLE = "Contact list in a public channel";
  const p = await as(browser, api, priya.cookie, "/ws/work/report-incident"); await p.page.locator("#rp-title").fill(TITLE, SLOW); await p.page.locator("#rp-desc").fill("A synthetic list of names was posted for guests to read."); await p.page.getByRole("radio", { name: "Yes", exact: true }).check(); await p.page.getByRole("button", { name: "Send report" }).click(); await expect(p.page).toHaveURL(new RegExp(`/ws/work/${ID}$`), SLOW);
  await expect(p.page.getByTestId("incident-receipt")).toContainText("Waiting to be looked at", SLOW); await expect(p.page.locator("main#content")).not.toContainText(/deadline|notice to|customer/i); await p.close();
  const j = await as(browser, api, jordan.cookie, `/ws/incidents/${ID}`); await expect(j.page.getByTestId("incident-next")).toContainText("The first deadline is", SLOW); await tab(j.page, "Notifications"); const notice = j.page.getByTestId("incident-notice"); await expect(notice).toContainText("Nobody has started the triage yet."); await accessible(j.page);
  await notice.getByRole("button", { name: /^Record as sent: / }).click(); await j.page.getByRole("dialog").getByRole("button", { name: "Record as sent", exact: true }).click(); await said(j.page, "Recorded as sent"); await j.page.getByTestId("incident-next").getByRole("button", { name: "Start triage" }).click(); await said(j.page, `${ID} is now Triage`); await expect(notice).toHaveCount(1); await j.close();
  expect(api.failures).toEqual([]);
});

test("a restricted incident does not exist for a Process Owner who is not on it, until they are named", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); const owen = await api.member("owen@northwind.example", "owner", "Owen Hart"); const priya = await api.member("priya@northwind.example", "employee", "Priya Nair");
  const id = (await ok(api, "POST", "ws/incident-reports", { title: "Concern about a colleague", description: "A synthetic concern that stays confidential.", restricted: true }, priya.cookie)).id as string;
  const w = await as(browser, api, owen.cookie, "/ws/incidents"); await expect(w.page.getByText("No incidents yet. Reports from My Work appear here.")).toBeVisible(SLOW); await push(w.page, `/ws/incidents/${id}`); await expect(w.page.getByText("No such incident")).toBeVisible(SLOW); await expect(w.page.locator("main#content")).not.toContainText("Concern");
  const gone = w.errors.filter((e) => /status of 404/.test(e)); expect(w.errors).toEqual(gone); w.errors.length = 0; // the browser logs the 404 itself
  await ok(api, "POST", `ws/incidents/${id}/people`, { add: [owen.id] }, jordan.cookie); await push(w.page, "/ws/work"); await w.page.reload(); await settle(w.page); await push(w.page, `/ws/incidents/${id}`); await expect(w.page.getByRole("heading", { level: 1, name: "Concern about a colleague" })).toBeVisible(SLOW); await expect(w.page.locator("main#content").getByText("Restricted", { exact: true }).first()).toBeVisible(); await w.close();
});

test("the company chooses in Governance that two people decide a breach; loosening it again needs a second admin", async ({ browser, baseURL }) => {
  test.setTimeout(420_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"), casey = await api.member("casey@northwind.example", "admin", "Casey Morgan"), riley = await api.member("riley@northwind.example", "admin", "Riley Chen");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart"), priya = await api.member("priya@northwind.example", "employee", "Priya Nair"); const NAME = "Who decides whether an incident is a personal data breach";
  const TWO = "Two people: by duty, and a second Company Admin confirms", ANY = "Any other Company Admin"; api.dir.memberships.find((m) => m.userId === priya.id)!.duties = ["privacy_officer"];

  // stricter: at once
  const j = await as(browser, api, jordan.cookie, "/ws/team/governance"); await expect(j.page.getByRole("heading", { name: "Incidents", exact: true })).toBeVisible(SLOW);
  const change = async (to: string, reason: string) => { await j.page.getByRole("button", { name: `Change: ${NAME}` }).click(SLOW); const dlg = j.page.getByRole("dialog", { name: NAME }); await dlg.locator("#gov-val").click(); await j.page.getByRole("option", { name: to, exact: true }).click(); await dlg.locator("#gov-reason").fill(reason); await accessible(j.page); await dlg.getByRole("button", { name: /^(Apply|Request change)$/ }).click(); };
  await change(TWO, "We want a second pair of eyes"); await said(j.page, TWO); await expect(j.page.getByRole("region", { name: "Incidents" })).toContainText(TWO, SLOW);

  // the Privacy Officer, a Member without the module, decides; it only counts once a Company Admin confirms it with reasons of their own
  const id = await investigated(api, owen.cookie, jordan.cookie, owen.id);
  const p = await as(browser, api, priya.cookie, `/ws/work/${id}`); await tab(p.page, "Breach assessment"); await p.page.getByTestId("incident-decision").getByRole("button", { name: "Decide", exact: true }).click(SLOW); const dlg = p.page.getByRole("dialog", { name: "Breach decision" }); await expect(dlg).toContainText("It counts once a second Company Admin has confirmed it.");
  await dlg.getByRole("radio", { name: "Yes, it is a personal data breach" }).check(); await dlg.getByRole("checkbox", { name: "The authority" }).check(); await dlg.locator("#ib-why").fill("The list held names and addresses of customers."); await dlg.getByRole("button", { name: "Record the decision" }).click(); await confirmItsYou(p.page, api, "priya@northwind.example", p.errors); await said(p.page, "Sent to a second Company Admin to confirm");
  await expect(p.page.getByTestId("incident-request")).toContainText("You asked for this, so somebody else decides.", SLOW); expect((await view(api, id, jordan.cookie)).decisions).toEqual([]); await p.close();
  const c = await as(browser, api, casey.cookie, `/ws/incidents/${id}`); await tab(c.page, "Breach assessment"); await expect(c.page.getByTestId("incident-request")).toContainText("Decided by Priya Nair as Privacy Officer.", SLOW); await accessible(c.page);
  await c.page.getByTestId("incident-request").getByRole("button", { name: "Approve" }).click(); await c.page.getByRole("dialog").locator("#rd-text").fill("Read the assessment and agreed."); await c.page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click(); await confirmItsYou(c.page, api, "casey@northwind.example", c.errors); await said(c.page, "Approved");
  await expect(c.page.getByRole("list", { name: "Decisions, newest first" })).toContainText(/Confirmed by Casey Morgan.*Read the assessment and agreed\./, SLOW); await tab(c.page, "Notifications"); const notices = c.page.getByTestId("incident-notice"); await expect(notices).toHaveCount(2); await expect(notices.filter({ hasText: "Tell the authority" })).toContainText("The breach decision asks for this notice."); await expect(notices.filter({ hasText: "Customer breach notice" })).toContainText(/Not needed.*does not ask for it/); await c.close();

  // looser: a request that another admin approves; until then the setting stays
  await change(ANY, "Our second admin is on long leave"); await said(j.page, "a second admin approves it"); await expect(j.page.getByRole("region", { name: "Incidents" })).toContainText(TWO); await expect(j.page.getByRole("button", { name: `Change: ${NAME}` })).toBeDisabled(SLOW); await j.close();
  const r = await as(browser, api, riley.cookie, "/ws/team/requests"); await r.page.getByRole("button", { name: /^More actions for Loosen who decides whether an incident/i }).click(SLOW); await r.page.getByRole("menuitem", { name: /^Approve: / }).click(); await r.page.getByLabel(/^Reason/).fill("Agreed until the summer"); await r.page.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).click(); await confirmItsYou(r.page, api, "riley@northwind.example", r.errors);
  await expect.poll(async () => ((await api.dir.governanceOf(api.company)).company.values["incident.breachDecider"] as { v?: unknown } | undefined)?.v, SLOW).toBe("admin"); await push(r.page, "/ws/team/governance"); await expect(r.page.getByRole("region", { name: "Incidents" })).toContainText(ANY, SLOW); await r.close();
  const other = await investigated(api, owen.cookie, jordan.cookie, owen.id); expect((await view(api, other, jordan.cookie)).breach).toMatchObject({ setting: "admin", missing: true, nobody: false }); expect(api.failures).toEqual([]);
});
