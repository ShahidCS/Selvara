import { expect, test, type Browser, type ConsoleMessage, type Page } from "@playwright/test";
import { pstoreOf } from "@/server/closure";
import type { Account } from "@/server/billing";
import { withSetting } from "@/lib/governance";
import { ApiServer, confirmItsYou, settle } from "./apiServer";

/* SSO phase S4: SCIM provisioning in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts). The Company Owner asks for a token, a second admin approves it, the owner opens it once; the identity provider
   (called here directly) adds a person and asks to deactivate an admin, which is held; a third admin applies it. tests/unit/scim.test.ts
   covers every rule. Synthetic people, company and domains only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);

async function account(api: ApiServer, plan: string) {
  await pstoreOf(api.d).tx({ id: null, name: "test", ip: "test" }, Date.now(), async (t) => {
    const acc = { tenantId: api.company, ref: "northwind", company: "Northwind Payments", plan, cycle: "Monthly", currency: "USD", country: "US",
      contact: { name: "Accounts Team", email: "accounts@northwind.example" }, address: "1 Test Street", method: "Invoice and bank transfer",
      status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: Date.now() } satisfies Account;
    const cur = await t.get<Account>("billing-account", api.company);
    if (cur) await t.update("billing-account", api.company, acc, cur.version); else await t.insert("billing-account", api.company, api.company, acc);
  });
}
async function as(browser: Browser, api: ApiServer, cookie: string, to: string) {
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie);
  await page.goto("/ws/work"); await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await push(page, to);
  return { page, errors, close: () => ctx.close() };
}

test("SSO S4: a SCIM token is approved by a second admin and shown once; a held deactivation is applied by another admin", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!);
  const dns = new Map<string, string[][]>();
  api.d.txt = async (host) => { const r = dns.get(host); if (!r) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return r; };
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery"); // the first admin is the Company Owner
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  const riley = await api.member("riley@northwind.example", "admin", "Riley Chen");
  await account(api, "Professional");
  const dom = (await api.call("POST", "team/domains", { domain: "northwind.example" }, jordan.cookie)).body as { id: string; host: string; value: string };
  dns.set(dom.host, [[dom.value]]); expect((await api.call("POST", `team/domains/${dom.id}/verify`, {}, jordan.cookie)).status).toBe(200);
  const gov = (await api.dir.governanceOf(api.company)).company;
  await api.dir.setGovernance(api.company, "", withSetting(gov, "scim.enabled", "on", { by: "test", byId: "" }, Date.now()), Date.now(),
    { at: Date.now(), actor: "test", action: "governance.set", target: "scim.enabled", cat: "Access", space: "ws", ip: "test", tenantId: api.company });

  // the Company Owner asks for a token
  const j = await as(browser, api, jordan.cookie, "/ws/team/scim");
  await expect(j.page.getByRole("tab", { name: "Provisioning" })).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect(j.page.getByText("Provisioning is on")).toBeVisible({ timeout: 30_000 });
  await expect(j.page.getByLabel("SCIM base URL")).toHaveValue(`${baseURL}/api/scim/v2`);
  await j.page.getByRole("button", { name: "Ask for a token" }).click();
  await j.page.getByLabel("Label").fill("Okta");
  await j.page.getByRole("button", { name: "Ask for approval" }).click();
  const tokens = j.page.getByRole("table", { name: "SCIM tokens" });
  await expect(tokens.getByText("Pending approval")).toBeVisible({ timeout: 30_000 });
  await expect(j.page.getByRole("button", { name: 'Withdraw: Create SCIM token "Okta"' })).toBeVisible();

  // a second admin approves it, and cannot open it
  const c = await as(browser, api, casey.cookie, "/ws/team/scim");
  await expect(c.page.getByText("Only the Company Owner, or an admin they asked to manage settings, asks for a SCIM token.")).toBeVisible({ timeout: 30_000 });
  await c.page.getByRole("button", { name: 'Actions for Create SCIM token "Okta"' }).click();
  await c.page.getByRole("menuitem", { name: 'Approve: Create SCIM token "Okta"' }).click();
  await c.page.getByLabel(/Reason/).fill("Approved for the Okta set-up this week");
  await c.page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await confirmItsYou(c.page, api, "casey@northwind.example", c.errors); // BP-029
  await expect(c.page.getByRole("table", { name: "SCIM tokens" }).getByText("Approved, open it")).toBeVisible({ timeout: 30_000 });
  await c.page.getByRole("table", { name: "SCIM tokens" }).getByRole("button", { name: "Actions for Okta" }).click();
  await expect(c.page.getByRole("menuitem", { name: 'Open "Okta" (shown once)' })).toHaveCount(0);
  await c.page.keyboard.press("Escape");
  expect(c.errors).toEqual([]); await c.close();

  // the requester opens it once
  await j.page.reload(); await settle(j.page); await push(j.page, "/ws/team/scim");
  await tokens.getByRole("button", { name: "Actions for Okta" }).click({ timeout: 30_000 });
  await j.page.getByRole("menuitem", { name: 'Open "Okta" (shown once)' }).click();
  await j.page.getByRole("button", { name: "Show the token" }).click();
  const field = j.page.getByLabel("Token (shown once)");
  await expect(field).toHaveValue(/^scim_northwind_s\d+_[A-Za-z0-9_-]{43}$/, { timeout: 30_000 });
  const token = await field.inputValue();
  await j.page.getByRole("button", { name: "Done" }).click();
  await expect(tokens.getByText("Active", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(j.errors).toEqual([]); await j.close();

  // the identity provider adds a person, links Casey, then asks to deactivate Casey (an admin): held
  const scim = (method: string, path: string, body: Record<string, unknown>) => api.call(method, `scim/v2/${path}`, body, undefined, { authorization: `Bearer ${token}`, "content-type": "application/scim+json", origin: "" });
  const made = await scim("POST", "Users", { userName: "avery@northwind.example", name: { givenName: "Avery", familyName: "Stone" } });
  expect(made.status).toBe(201);
  const linked = (await scim("POST", "Users", { userName: "casey@northwind.example" })).body as { id: string };
  const held = await scim("PATCH", `Users/${linked.id}`, { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", value: { active: false } }] });
  expect(held.status).toBe(409);

  // a third admin applies it
  const r = await as(browser, api, riley.cookie, "/ws/team/scim");
  const heldTable = r.page.getByRole("table", { name: "Held changes" });
  await expect(heldTable.getByText("Privileged person")).toBeVisible({ timeout: 30_000 });
  await heldTable.getByRole("button", { name: "Actions for Casey Morgan" }).click();
  await r.page.getByRole("menuitem", { name: "Apply: deactivate Casey Morgan" }).click();
  await confirmItsYou(r.page, api, "riley@northwind.example", r.errors); // BP-029
  await expect(r.page.getByText("Nothing is waiting. Changes that need a company admin appear here.")).toBeVisible({ timeout: 30_000 });
  expect((await api.dir.members(api.company, "")).find((m) => m.userId === casey.id)?.status).toBe("Removed");
  expect(api.store.auditLog.filter((x) => x.action.startsWith("scim.")).map((x) => x.action)).toEqual(expect.arrayContaining(["scim.token.requested", "scim.token.approved", "scim.token.revealed", "scim.user.created", "scim.user.held", "scim.user.deactivated"]));
  expect(r.errors).toEqual([]); await r.close();
});

test("SSO S5: the Company Owner maps a pushed group to a role and a duty, a second admin approves it, and the members get both", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!);
  const dns = new Map<string, string[][]>();
  api.d.txt = async (host) => { const r = dns.get(host); if (!r) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return r; };
  const jordan = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await api.member("casey@northwind.example", "admin", "Casey Morgan");
  await account(api, "Professional");
  const dom = (await api.call("POST", "team/domains", { domain: "northwind.example" }, jordan.cookie)).body as { id: string; host: string; value: string };
  dns.set(dom.host, [[dom.value]]); await api.call("POST", `team/domains/${dom.id}/verify`, {}, jordan.cookie);
  const gov = (await api.dir.governanceOf(api.company)).company;
  await api.dir.setGovernance(api.company, "", withSetting(gov, "scim.enabled", "on", { by: "test", byId: "" }, Date.now()), Date.now(),
    { at: Date.now(), actor: "test", action: "governance.set", target: "scim.enabled", cat: "Access", space: "ws", ip: "test", tenantId: api.company });
  // a token, issued through the routes (its screens are covered above)
  const id = ((await api.call("POST", "ws/scim-tokens", { label: "Okta", days: 90, ips: [] }, jordan.cookie)).body as { id: string }).id;
  const ap = ((await api.call("GET", "ws/data/scim", {}, jordan.cookie)).body as { tokens: { id: string; approvalId: string }[] }).tokens.find((t) => t.id === id)!.approvalId;
  await api.approve("ws/four-eyes", ap, "Approved for the Okta set-up this week", "casey@northwind.example", casey.cookie);
  const token = ((await api.call("POST", `ws/scim-tokens/${id}/reveal`, {}, jordan.cookie)).body as { full: string }).full;
  const scim = (method: string, path: string, body: Record<string, unknown>) => api.call(method, `scim/v2/${path}`, body, undefined, { authorization: `Bearer ${token}`, "content-type": "application/scim+json", origin: "" });
  const avery = ((await scim("POST", "Users", { userName: "avery@northwind.example", name: { givenName: "Avery", familyName: "Stone" } })).body as { id: string }).id;
  expect((await scim("POST", "Groups", { displayName: "Risk team", members: [{ value: avery }] })).status).toBe(201);

  const j = await as(browser, api, jordan.cookie, "/ws/team/scim");
  const groups = j.page.getByRole("table", { name: "Groups" });
  await expect(groups.getByText("Risk team")).toBeVisible({ timeout: 30_000 });
  await groups.getByRole("button", { name: "Actions for Risk team" }).click();
  await j.page.getByRole("menuitem", { name: "Map Risk team to a role or duties" }).click();
  await j.page.getByLabel("Role for members of Risk team").click();
  await j.page.getByRole("option", { name: "Risk Analyst" }).click();
  await j.page.getByRole("checkbox", { name: "Privacy Officer" }).check(); // decides nothing: given at once
  await j.page.getByRole("button", { name: "Ask for approval" }).click();
  await expect(groups.getByText("To Risk Analyst + Privacy Officer")).toBeVisible({ timeout: 30_000 });
  expect(j.errors).toEqual([]); await j.close();

  const c = await as(browser, api, casey.cookie, "/ws/team/scim");
  await c.page.getByRole("button", { name: 'Actions for Map group "Risk team" to Risk Analyst + Privacy Officer' }).click({ timeout: 30_000 });
  await c.page.getByRole("menuitem", { name: 'Approve: Map group "Risk team" to Risk Analyst + Privacy Officer' }).click();
  await c.page.getByLabel(/Reason/).fill("Approved: the risk team analyses risks");
  await c.page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await confirmItsYou(c.page, api, "casey@northwind.example", c.errors); // BP-029
  await expect(c.page.getByRole("table", { name: "Groups" }).getByText("Risk Analyst + Privacy Officer", { exact: true })).toBeVisible({ timeout: 30_000 });
  const m = (await api.dir.members(api.company, "")).find((x) => x.userId === avery);
  expect(m?.role).toBe("analyst"); expect(m?.duties).toEqual(["privacy_officer"]);
  expect(c.errors).toEqual([]); await c.close();
});
