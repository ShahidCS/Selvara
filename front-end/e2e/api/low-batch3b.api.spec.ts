import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { COOKIE } from "@/server/core";
import { ApiServer, PW, settle } from "./apiServer";

/* Low findings, batch 3b (GAP-083), in the production screens (NEXT_PUBLIC_API_MODE=http) against the real server code over the in-memory
   stand-ins (apiServer.ts): Audit Logs in the Admin Console pages through the whole platform log and narrows it to days, shows the platform's
   RoPA register from the server and exports it (recorded), and builds an evidence package on the server (recorded, listed). Platform Support,
   no elevation. Synthetic people and entries only. */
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

  // the RoPA register: the server's, read-only; the export is recorded first
  await page.getByRole("tab", { name: "RoPA register" }).click();
  await expect(page.getByText("draft for the data protection officer's review", { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("PA-17", { exact: true })).toBeVisible();
  const csv = await download(page, () => page.getByRole("button", { name: "CSV" }).click());
  expect(csv.name).toBe("RoPA-register.csv"); expect(csv.text.split("\n")[0]).toBe("id,scope,name,purpose,basis,subjects,data,recipients,transfers,retention,tom");
  expect(csv.text.split("\n")).toHaveLength(18);
  await expect.poll(() => api.store.auditLog.filter((x) => x.action === "ropa.exported").map((x) => x.target)).toEqual(["17 activities, CSV"]);

  // the evidence package: built by the server, recorded with its digests, listed from the log
  await page.getByRole("tab", { name: "Evidence package" }).click();
  await expect(page.getByText("No packages yet")).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("First day (UTC)").fill(isoDay(day0)); await page.getByLabel("Last day (UTC)").fill(isoDay(day0 + DAY));
  const pkg = await download(page, () => page.getByRole("button", { name: "Generate and download package" }).click());
  expect(pkg.name).toMatch(/^PEXP-\d{12}-[0-9A-F]{6}\.json$/);
  const file = JSON.parse(pkg.text) as { package: string; entries: { target: string }[]; ropa: unknown[]; manifest: { entries: number; entriesSha256: string; ropaSha256: string; chainVerified: boolean } };
  expect(file.manifest).toMatchObject({ entries: 288, chainVerified: true }); expect(file.entries[0].target).toBe("entry 0");
  expect(createHash("sha256").update(JSON.stringify(file.entries)).digest("hex")).toBe(file.manifest.entriesSha256);
  const rec = api.store.auditLog.filter((x) => x.action === "evidence.package.generated");
  expect(rec).toHaveLength(1); expect(rec[0].target).toContain(file.manifest.entriesSha256);
  await expect(page.getByRole("status").filter({ hasText: file.manifest.entriesSha256 })).toBeVisible();
  const row = page.getByRole("table", { name: "Evidence packages generated" }).getByText(file.package, { exact: true });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click(); // the whole entry, digests in full, to compare with the file an auditor holds
  const drawer = page.getByRole("dialog", { name: `Evidence package ${file.package}` });
  await expect(drawer.getByText(file.manifest.ropaSha256, { exact: true })).toBeVisible();
  await expect(drawer.getByText(file.manifest.entriesSha256, { exact: true })).toBeVisible();

  expect(api.failures).toEqual([]); expect(errors).toEqual([]);
  await ctx.close();
});
