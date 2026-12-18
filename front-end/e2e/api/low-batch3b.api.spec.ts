import { readFileSync } from "node:fs";
import { latestSession } from "../../tests/unit/elevationTestSession";
import { createHash } from "node:crypto";
import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { COOKIE } from "@/server/core";
import type { AuditRow } from "@/server/types";
import { testAuthenticator } from "../../tests/unit/passkeyHelper";
import { ApiServer, PW, settle } from "./apiServer";

/* Low findings, batch 3b (GAP-083), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts): Audit Logs in the Admin Console pages through the whole platform log and narrows it to days, and shows the
   platform's RoPA register from the server. Platform Support, no elevation. Owner decision 2026-12-05: the register's export and an evidence
   package are asked for with a reason, a second elevated super admin approves each (here through the API), and the asker downloads each once
   under Export requests (recorded, the package listed). Synthetic people and entries only. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
const DAY = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** A Platform Support account (password and an authenticator app), signed in: the session cookie's value. */
async function support(api: ApiServer, email: string, person: string) {
  const id = await api.auth.createUser(email, PW, person); await api.auth.confirmUser(id);
  await api.store.insertProfile({ id, email, person, status: "Active", requestedAt: Date.now() }); api.dir.staff.set(id, "support");
  const st = await api.call("POST", "auth/sign-in", { email, password: PW });
  const v = await api.call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await api.code(email) });
  const cookie = v.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1]; if (!cookie) throw new Error(`sign-in failed: ${v.status}`);
  return cookie;
}
/** A platform super admin signed in with a synthetic passkey (registered at this first sign-in): id and the session cookie's value. */
async function superAdmin(api: ApiServer, email: string, person: string) {
  const id = await api.auth.createUser(email, PW, person); await api.auth.confirmUser(id);
  await api.store.insertProfile({ id, email, person, status: "Active", requestedAt: Date.now() }); api.dir.staff.set(id, "super");
  const key = await testAuthenticator(api.d.site.rpId, api.origin);
  const st = (await api.call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
  const v = await api.call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) });
  const cookie = v.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1]; if (!cookie) throw new Error(`sign-in failed: ${v.status} ${JSON.stringify(v.body)}`);
  return { id, cookie };
}
/** An elevation started now (the passkey step-up before it is proven in admin-batch3.test.ts). */
async function elevate(api: ApiServer, p: { id: string }, name: string) {
  const at = Date.now();
  const entry: AuditRow = { at, actor: name, actorId: p.id, tenantId: null, action: "platform.elevation.started", target: "OPS-7", cat: "Access", space: "admin", ip: "198.51.100.7" };
  expect(await api.d.plat.startElevation(p.id, { reason: "Reviewing platform export requests", ticket: "OPS-7", minutes: 30 }, at, entry, await latestSession(api.d.store, p.id))).not.toBeNull();
}
async function download(page: Page, click: () => Promise<void>) {
  const [d] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), click()]);
  return { name: d.suggestedFilename(), text: readFileSync((await d.path())!, "utf8") };
}

test("GAP-083: the whole platform log, the RoPA register and an evidence package, from the server", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const api = new ApiServer(baseURL!); const cookie = await support(api, "sam@platform.example", "Sam Hayes");
  const now = Date.now(); const day0 = Date.parse(`${isoDay(now - 5 * DAY)}T00:00:00Z`);
  for (let i = 0; i < 650; i++) await api.store.audit({ at: day0 + i * 10 * 60_000, actor: "Platform job", actorId: null, tenantId: null, action: "platform.test.entry", target: `entry ${i}`, cat: "System", space: "admin", ip: "system" });
  const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 400)); });
  page.on("pageerror", (e) => errors.push(e.message));
  await api.serve(page, cookie);
  await page.goto("/admin/customers"); await settle(page); // a full load passes the sign-in page to the role's start page
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  await push(page, "/admin/adminlog");

  // the log: 300 a page, newest first, older pages on request; the first page verifies the chain
  await expect(page.getByText("Chain verified")).toBeVisible({ timeout: 60_000 });
  const status = page.locator("#all-help");
  await expect(status).toContainText("300 entries shown, newest first, all days; older entries below");
  await page.getByRole("button", { name: "Load older entries" }).click();
  await expect(status).toContainText("600 entries shown");
  // a range of days: the first day of the seeded entries only (144 of them, every 10 minutes)
  await page.getByLabel("First day (UTC)").fill(isoDay(day0)); await page.getByLabel("Last day (UTC)").fill(isoDay(day0));
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(status).toContainText(`144 entries shown, newest first, ${isoDay(day0)} to ${isoDay(day0)} (UTC).`);
  await expect(page.getByRole("button", { name: "Load older entries" })).toHaveCount(0);

  // owner decision 2026-12-05: each file is asked for with a reason, a second elevated super admin approves it, then the asker downloads it
  const ravi = await superAdmin(api, "ravi@platform.example", "Ravi Shah"); await elevate(api, ravi, "Ravi Shah");
  const approveLatest = async () => {
    const reqs = (await api.call("GET", "admin/approvals", {}, ravi.cookie)).body as { id: string; kind: string; status: string }[];
    const mine = reqs.filter((a) => a.kind === "platform-audit-export" && a.status === "Pending"); expect(mine).toHaveLength(1);
    expect((await api.call("POST", `admin/approvals/${mine[0].id}/approve`, { reason: "Checked the reason and the range" }, ravi.cookie)).status).toBe(200);
  };
  const askFor = async (dialog: string) => {
    const d = page.getByRole("dialog", { name: dialog });
    await d.getByLabel("Reason (at least 10 characters)").fill("Quarterly evidence for the external auditor");
    await d.getByRole("button", { name: "Ask for approval" }).click();
    await expect(d).toHaveCount(0);
  };

  // the RoPA register: the server's, read-only; its export is a request, recorded only when the file is made
  await page.getByRole("tab", { name: "RoPA register" }).click();
  await expect(page.getByText("draft for the data protection officer's review", { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("PA-17", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Ask for an export" }).click();
  await page.getByRole("dialog", { name: "Ask to export the RoPA register" }).getByRole("radio", { name: "CSV" }).click();
  await askFor("Ask to export the RoPA register");
  await expect.poll(() => api.store.auditLog.filter((x) => x.action === "approval.platform-audit-export.requested").length).toBe(1);
  expect(api.store.auditLog.filter((x) => x.action === "ropa.exported")).toEqual([]);
  await approveLatest();

  // the evidence package: asked for the same way
  await page.getByRole("tab", { name: "Evidence package" }).click();
  await expect(page.getByText("No packages yet")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Ask for a package" }).click();
  const ask = page.getByRole("dialog", { name: "Ask for an evidence package" });
  await ask.getByLabel("First day (UTC)").fill(isoDay(day0)); await ask.getByLabel("Last day (UTC)").fill(isoDay(day0 + DAY));
  await askFor("Ask for an evidence package");
  await approveLatest();

  // Export requests: the asker downloads each once; the server records the file and the download
  await page.getByRole("tab", { name: "Export requests" }).click();
  const mineTable = page.getByRole("table", { name: "Your exports" });
  await expect(mineTable.getByText("Ready to download")).toHaveCount(2, { timeout: 30_000 });
  const csv = await download(page, () => mineTable.getByRole("button", { name: "Download: Export the platform's RoPA register, CSV" }).click());
  expect(csv.name).toBe("RoPA-register.csv"); expect(csv.text.split("\n")[0]).toBe("id,scope,name,purpose,basis,subjects,data,recipients,transfers,retention,tom");
  expect(csv.text.split("\n")).toHaveLength(18);
  await expect.poll(() => api.store.auditLog.filter((x) => x.action === "ropa.exported").map((x) => x.target)).toEqual(["17 activities, CSV"]);
  await expect(mineTable.getByText("Downloaded")).toBeVisible({ timeout: 30_000 });
  const pkg = await download(page, () => mineTable.getByRole("button", { name: `Download: Generate an evidence package of the platform log, ${isoDay(day0)} to ${isoDay(day0 + DAY)} (UTC)` }).click());
  expect(pkg.name).toMatch(/^PEXP-\d{12}-[0-9A-F]{6}\.json$/);
  const file = JSON.parse(pkg.text) as { package: string; entries: { target: string }[]; ropa: unknown[]; manifest: { entries: number; entriesSha256: string; ropaSha256: string; chainVerified: boolean } };
  expect(file.manifest).toMatchObject({ entries: 288, chainVerified: true }); expect(file.entries[0].target).toBe("entry 0");
  expect(createHash("sha256").update(JSON.stringify(file.entries)).digest("hex")).toBe(file.manifest.entriesSha256);
  const rec = api.store.auditLog.filter((x) => x.action === "evidence.package.generated");
  expect(rec).toHaveLength(1); expect(rec[0].target).toContain(file.manifest.entriesSha256);
  expect(api.store.auditLog.filter((x) => x.action === "platform.export.downloaded")).toHaveLength(2);
  await expect(mineTable.getByText("Downloaded")).toHaveCount(2, { timeout: 30_000 });
  // the package made is listed from the log's own entry, digests in full
  await page.getByRole("tab", { name: "Evidence package" }).click();
  const row = page.getByRole("table", { name: "Evidence packages generated" }).getByText(file.package, { exact: true });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click(); // the whole entry, digests in full, to compare with the file an auditor holds
  const drawer = page.getByRole("dialog", { name: `Evidence package ${file.package}` });
  await expect(drawer.getByText(file.manifest.ropaSha256, { exact: true })).toBeVisible();
  await expect(drawer.getByText(file.manifest.entriesSha256, { exact: true })).toBeVisible();

  expect(api.failures).toEqual([]); expect(errors).toEqual([]);
  await ctx.close();
});
