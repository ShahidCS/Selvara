import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import type { MemoryWsStore } from "@/server/ws/store";
import type { Policy } from "@/server/ws/policies";
import { ApiServer, settle } from "./apiServer";

/* Emergency policy changes in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory stand-ins
   (apiServer.ts): while one waits for its approval the next is not offered, with the reason; a second one opens on its own text; an emergency change in force
   without an approval is shown to a company admin on the policy and in My Work, and they decide; the policy's owner is told what they do next.
   Synthetic people and company only. */
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const DEV_ONLY = /_clientMiddlewareManifest/; const NAME = "Access policy";
async function as(browser: Browser, api: ApiServer, cookie: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie); await page.goto("/ws/work"); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  return { page, errors, close: () => ctx.close() };
}
const ok = async (api: ApiServer, method: string, path: string, body: Record<string, unknown>, cookie: string) => {
  const r = await api.call(method, path, body, cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body as Record<string, unknown>;
};

test("a repeated emergency change opens on its own text; one in force without an approval is a company admin's decision", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!);
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await api.member("owen@northwind.example", "owner", "Owen Hart");
  const record = (id: string) => (api.d.ws as MemoryWsStore).rows.get(`${api.company}\u0000policy\u0000${id}`)!.data as unknown as Policy;
  /** Two emergency changes that waited together, as an older record holds: the rule that one waits at a time is set aside while they are made. */
  const seed = async () => {
    const id = String((await ok(api, "POST", "ws/policies", { name: NAME, body: "Approved text.", cycle: 12 }, jordan.cookie)).id); const at = `ws/policies/${id}`;
    await ok(api, "POST", `${at}/submit`, { approverId: owen.id }, jordan.cookie);
    const { hash } = await ok(api, "POST", `${at}/review`, {}, owen.cookie);
    await ok(api, "POST", `${at}/approve`, { reason: "Reviewed with the team", hash }, owen.cookie); await ok(api, "POST", `${at}/publish`, { hash }, owen.cookie);
    for (const text of ["First emergency text.", "Second emergency text."]) {
      await ok(api, "PATCH", at, { name: NAME, body: text, note: "Urgent wording" }, jordan.cookie);
      for (const x of record(id).exceptions) x.status = "Approved";
      await ok(api, "POST", `${at}/emergency`, { reason: "Active incident on the estate" }, jordan.cookie);
    }
    for (const x of record(id).exceptions) x.status = "Pending";
    // the first one is rejected after the second was published: after a rejection a normal approval comes first
    const r = await ok(api, "POST", `${at}/exceptions/PX-1/review`, {}, casey.cookie); await ok(api, "POST", `${at}/exceptions/PX-1`, { decision: "reject", reason: "No incident supports this", hash: r.hash }, casey.cookie);
    return id;
  };
  /** The second change is rejected and in force, with the first one's number. */
  const unapproved = (id: string) => {
    const p = record(id);
    p.versions[2].ver = p.exceptions[1].ver = p.ver = "1.1"; Object.assign(p.exceptions[1], { status: "Rejected", decidedBy: "Casey Morgan" });
  };
  const a = await seed(); const b = await seed(); unapproved(b); const c = await seed(); unapproved(c);
  await ok(api, "PATCH", `ws/policies/${a}`, { name: NAME, body: "Third text.", note: "Urgent wording" }, jordan.cookie); // a draft, while PX-2 waits
  const s = await as(browser, api, casey.cookie); const p = s.page;

  await push(p, `/ws/policies/${a}`);
  const why = /^Emergency change PX-2 \(v1\.2\) of this policy still waits for its retrospective approval, due by \d{4}-\d{2}-\d{2}\./;
  await expect(p.getByRole("button", { name: "Emergency publish" })).toBeDisabled({ timeout: 30_000 }); await expect(p.getByRole("note").filter({ hasText: why })).toBeVisible();
  await p.getByRole("button", { name: "Approve retrospectively" }).click();
  await expect(p.getByRole("dialog").getByRole("document")).toContainText("Second emergency text.", { timeout: 30_000 });
  await expect(p.getByRole("dialog")).not.toContainText("First emergency text."); await expect(p.getByTestId("policy-unapproved")).toHaveCount(0);
  await p.keyboard.press("Escape");

  await push(p, "/ws/work");
  const task = p.getByTestId("my-tasks").getByRole("listitem").filter({ hasText: `Decide on ${NAME} v1.1: in force without an approval` });
  await expect(task).toHaveCount(2); await task.first().getByRole("button", { name: "Open" }).click();
  await push(p, `/ws/policies/${b}`);
  const card = p.getByRole("region", { name: "Emergency change v1.1 is in force without an approval" });
  await expect(card).toContainText("Its retrospective approval was rejected (PX-2). Members read this text until you decide."); await expect(p.getByText("so it does not stay in force")).toHaveCount(1); // PX-1 only
  await card.getByRole("button", { name: "Put v1.0 back in force" }).click();
  await p.getByRole("dialog").getByLabel(/^Reason/).fill("The approved text applies");
  await p.getByRole("dialog").getByRole("button", { name: "Put v1.0 back in force" }).click();
  await expect(p.locator("#toast")).toContainText("v1.0 is in force again"); await expect(card).toHaveCount(0);
  await expect(p.getByText("Approved text.", { exact: true })).toBeVisible();

  // before a decision, an owner of the company sees that it is waiting for a company admin, and gets no decision
  const o = await as(browser, api, owen.cookie); await push(o.page, `/ws/policies/${c}`);
  await expect(o.page.getByText("It stays in force until a company admin decides.")).toBeVisible({ timeout: 30_000 }); await expect(o.page.getByTestId("policy-unapproved")).toHaveCount(0);
  await o.close();

  await push(p, `/ws/policies/${c}`);
  await card.getByRole("button", { name: "Start a normal approval" }).click();
  await p.getByRole("dialog").getByLabel(/^Reason/).fill("The change is still needed");
  await p.getByRole("dialog").getByRole("button", { name: "Start the approval" }).click();
  await expect(p.locator("#toast")).toContainText("Draft v1.2 created"); await expect(card).toContainText("Casey Morgan started a normal approval of it");
  await expect(card).toContainText("The policy owner (Jordan Avery) submits draft v1.2 for review.");
  await push(p, "/ws/work"); await expect(p.getByTestId("my-tasks")).toBeVisible(); await expect(task).toHaveCount(0);
  expect(s.errors).toEqual([]); expect(api.failures).toEqual([]); await s.close();

  // once it is started: other readers see what it waits for, and the policy's owner has the next step on the policy and in My Work
  const r = await as(browser, api, owen.cookie); await push(r.page, `/ws/policies/${c}`);
  await expect(r.page.getByText("It stays in force until v1.2 is approved and published. The policy owner (Jordan Avery) submits draft v1.2 for review.")).toBeVisible({ timeout: 30_000 });
  expect(r.errors).toEqual([]); await r.close();
  await ok(api, "POST", `ws/policies/${c}/owner`, { successorId: owen.id, reason: "Owen leads access management now" }, casey.cookie);
  const n = await as(browser, api, owen.cookie); const step = n.page.getByTestId("my-tasks").getByRole("listitem").filter({ hasText: `Submit ${NAME} v1.2 for review` });
  await expect(step).toHaveCount(1); await step.getByRole("button", { name: "Open" }).click();
  await expect(n.page.getByText("Submit draft v1.2 for review.")).toBeVisible({ timeout: 30_000 });
  expect(n.errors).toEqual([]); await n.close();
});

/* Owner decisions 2026-12-30: an emergency change nobody could decide now is accepted, with a warning before and after; while it is undecided, who
   published it approves the next version only when nobody else could, and the submit dialog, the policy page and the approval window say so. */
test("an emergency change nobody can decide yet, and the approver of the next version while one waits", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const create = async (name: string) => String((await ok(api, "POST", "ws/policies", { name, body: "First text.", cycle: 12 }, jordan.cookie)).id);
  const a = await create("Backup policy"); const j = await as(browser, api, jordan.cookie); const p = j.page;
  await push(p, `/ws/policies/${a}`); await p.getByRole("button", { name: "Emergency publish" }).click({ timeout: 30_000 });
  await expect(p.getByRole("dialog")).toContainText("Nobody in your company can decide this emergency change now."); await expect(p.getByRole("dialog")).toContainText("You can still publish it");
  await p.getByRole("dialog").getByLabel(/^Emergency justification/).fill("Active incident on the estate, act now"); await p.getByRole("dialog").getByRole("button", { name: "Publish now (creates exception)" }).click();
  await expect(p.locator("#toast")).toContainText("Nobody in your company can decide it now"); const waits = p.getByRole("note").filter({ hasText: "Nobody in your company can decide emergency change PX-1 (v1.0) now." }); await expect(waits).toBeVisible();

  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan"); const b = await create("Access policy"); // Casey publishes it as an emergency change, then Jordan writes the next version
  await ok(api, "POST", `ws/policies/${b}/emergency`, { reason: "Active incident on the estate, act now" }, casey.cookie); await ok(api, "PATCH", `ws/policies/${b}`, { name: "Access policy", body: "Next text.", note: "The next version" }, jordan.cookie);
  await p.reload(); await settle(p); await expect(p.getByRole("button", { name: "Approve retrospectively" })).toBeVisible({ timeout: 60_000 }); await expect(waits).toHaveCount(0); // Casey can decide it
  await push(p, `/ws/policies/${b}`); await p.getByRole("button", { name: "Submit for review" }).click({ timeout: 30_000 });
  const because = "They may approve this version because nobody else in the company could."; await expect(p.getByRole("dialog")).toContainText(because);
  await p.getByRole("dialog").getByRole("button", { name: "Submit for review" }).click(); await expect(p.locator("#toast")).toContainText("Submitted for review");
  const c = await as(browser, api, casey.cookie); await push(c.page, `/ws/policies/${b}`); await c.page.getByRole("button", { name: "Approve", exact: true }).click({ timeout: 30_000 });
  await expect(c.page.getByTestId("next-approval")).toContainText(because); await c.page.keyboard.press("Escape");

  await api.member("owen@northwind.example", "owner", "Owen Hart"); await c.page.reload(); await settle(c.page); // somebody else can approve now
  await expect(c.page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled({ timeout: 60_000 }); await expect(c.page.getByRole("note").filter({ hasText: "cannot approve the next version. Name another approver" })).toBeVisible();
  await c.page.getByRole("button", { name: "Request changes" }).click(); await expect(c.page.getByTestId("next-approval")).toContainText("You can request changes or reject it.");
  await expect(c.page.getByRole("dialog").getByRole("button", { name: "Request changes" })).toBeVisible(); await c.page.keyboard.press("Escape");
  await p.reload(); await settle(p); await expect(p.getByText("Casey Morgan, the named approver, cannot approve v1.1.")).toBeVisible({ timeout: 60_000 });
  await p.getByRole("button", { name: "Withdraw" }).click(); await p.getByRole("dialog").getByLabel(/^Reason/).fill("Somebody else approves it"); await p.getByRole("dialog").getByRole("button", { name: "Withdraw" }).click();
  await p.getByRole("button", { name: "Submit for review" }).click(); await expect(p.getByRole("dialog")).toContainText("Not offered: Casey Morgan."); await expect(p.getByRole("dialog").getByLabel(/^Named approver/)).toContainText("Owen Hart");
  expect(j.errors).toEqual([]); expect(c.errors).toEqual([]); expect(api.failures).toEqual([]); await j.close(); await c.close();
});
