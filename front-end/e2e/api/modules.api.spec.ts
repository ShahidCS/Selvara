import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { SERVER_READY, modAllowed } from "@/lib/rbac";
import { ApiServer, settle, type Failure } from "./apiServer";

/* API-mode smoke test (hotfix after the v0.4.12 deploy). The demonstration build's suite never runs the production screens
   (NEXT_PUBLIC_API_MODE=http): this project serves them (playwright.config.ts, project "api", `next dev` in API mode) and answers /api from the
   real server code over the in-memory stand-ins (e2e/api/apiServer.ts). A company admin opens every workspace module and every Team & Rules
   tab: none may show "This page didn't load" or "Could not load ...", fail an /api read, or log a console error. Also: an ended session leads
   to the sign-in page (never the generic error), and a failing export-permission check is not retried in a loop. Synthetic data only. */
const TEAM_TABS = ["members", "settings", "gates", "perms", "exports", "rules", "retention"];
const push = (page: Page, to: string) => page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => Promise<boolean> } } }).next.router.push(p), to);
/** `next dev` alone asks for this file and the browser refuses it (nosniff); the production build has none. */
const DEV_ONLY = /_clientMiddlewareManifest/;
const show = (f: Failure[]) => f.map((x) => `${x.method} ${x.path} ${x.status} ${x.error}`);

async function company(api: ApiServer) {
  const admin = await api.member("jordan@northwind.example", "admin", "Jordan Avery");
  const owner = await api.member("owen@northwind.example", "owner", "Owen Hart");
  await api.member("ana@northwind.example", "analyst", "Ana Silva");
  const seed = async (path: string, body: Record<string, unknown>) => { const r = await api.call("POST", path, body, admin.cookie); expect(r.status, `${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300); };
  await seed("ws/frameworks", { short: "Internal", name: "Internal Baseline", version: "2026", kind: "Framework", region: "EU", lines: ["Encrypt data at rest", "Review access quarterly"] });
  await seed("ws/controls/adopt", { ids: ["GOV-1", "IAM-1"] });
  await seed("ws/evidence", { name: "Board minutes Q3", type: "Report" });
  await seed("ws/policies", { name: "Backup policy", body: "Back up daily" });
  await seed("ws/risks", { title: "Ransomware on file shares", ownerId: owner.id });
  await seed("ws/issues", { title: "Stale admin accounts", sev: "Medium", ownerId: owner.id });
  await seed("ws/vendors", { name: "Example Vendor Ltd", cat: "Cloud", tier: "High", data: false });
  await seed("ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" });
  return { admin, owner };
}
/** Opens a page in the app (as a click on the sidebar does) and waits for its heading, or its failure. */
async function open(page: Page, to: string) {
  await push(page, to);
  await expect(page.locator("main#content h1, main#content .page-error").first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
}
async function start(page: Page) {
  await page.goto("/ws/work");
  await settle(page);
  await expect(page.locator("main#content h1").first()).toBeVisible({ timeout: 60_000 });
}

test("a company admin opens every workspace module and Team & Rules tab", async ({ page, baseURL }) => {
  test.setTimeout(300_000);
  const api = new ApiServer(baseURL!); const { admin } = await company(api);
  await api.serve(page, admin.cookie);
  const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => { if (m.type() === "error" && !DEV_ONLY.test(m.text())) errors.push(m.text().slice(0, 800)); });
  page.on("pageerror", (e) => errors.push(`${e.message} ${(e.stack ?? "").split("\n").slice(1, 4).join(" ")}`));
  const routes = [...SERVER_READY.ws.filter((k) => modAllowed("admin", "ws", k, true)).map((m) => `/ws/${m}`), ...TEAM_TABS.map((t) => `/ws/team/${t}`)];
  expect(routes.length).toBeGreaterThan(25);
  await start(page);
  const problems: string[] = [];
  for (const r of routes) {
    errors.length = 0; api.failures.length = 0;
    await open(page, r);
    const broken = await page.getByText(/This page didn.t load|This page is taking longer|Selvara has been updated/).count();
    const banner = await page.locator(".load-error").count();
    if (broken || banner || api.failures.length || errors.length) problems.push(`${r}: ${broken ? "page did not load; " : ""}${banner ? `${await page.locator(".load-error").innerText()}; ` : ""}${[...show(api.failures), ...errors].join(" | ")}`);
  }
  expect(problems).toEqual([]);
});

test("an ended session leads to the sign-in page, never to the generic error", async ({ page, baseURL }) => {
  const api = new ApiServer(baseURL!); const { admin } = await company(api);
  await api.serve(page, admin.cookie);
  await start(page);
  await open(page, "/ws/frameworks");
  expect((await api.call("POST", "auth/sign-out", {}, admin.cookie)).status).toBe(204); // the server ends it (idle limit, signed out elsewhere)
  await push(page, "/ws/team"); // the next page asks the server for its data
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText(/Your session ended/)).toBeVisible();
  // WS1: only that it ended; the rules are on Your account › Security
  await expect(page.getByRole("status").filter({ hasText: "Sign in to continue." })).toHaveText("Your session ended. Sign in to continue.");
  await expect(page.getByText(/minutes without activity/)).toHaveCount(0);
  await expect(page.getByText(/This page didn.t load/)).toHaveCount(0);
});

test("a workspace page reloaded after the session ended: the sign-in page says why; a browser never signed in is told nothing", async ({ page, baseURL }) => {
  const api = new ApiServer(baseURL!); const { admin } = await company(api);
  await api.serve(page, admin.cookie);
  await start(page);
  await open(page, "/ws/frameworks");
  expect((await api.call("POST", "auth/sign-out", {}, admin.cookie)).status).toBe(204); // the server ends it (idle limit, signed out elsewhere)
  // On load the top bar's notices and the tour preferences (GET /api/me/...) are asked for alongside the session check; their 401 also keeps
  // why, but only while the tab still counts as signed in, so on a real network it depends on which answer comes first. The in-process
  // server answers at once: hold them back so that the session check answers first and alone decides what the sign-in page says.
  await page.route("**/api/me/**", async (route) => { await new Promise((r) => setTimeout(r, 3_000)); await route.fallback().catch(() => undefined); });
  await page.reload(); // the frame's first check, GET /api/auth/session, now answers 401
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole("status").filter({ hasText: "Sign in to continue." })).toHaveText("Your session ended. Sign in to continue.");
  await expect(page.getByText(/This page didn.t load/)).toHaveCount(0);

  // a new browser that was never signed in: the same 401, but no session ended, so the sign-in page gives no reason
  const fresh = await page.context().browser()!.newPage();
  try {
    await new ApiServer(baseURL!).serve(fresh, "");
    await fresh.goto("/ws/frameworks");
    await expect(fresh).toHaveURL(/\/login/);
    await expect(fresh.getByLabel("Work email")).toBeVisible({ timeout: 60_000 });
    await expect(fresh.getByText(/Sign in to continue/)).toHaveCount(0);
  } finally { await fresh.close(); }
});

test("a failing export-permission check is asked once, not again in a loop", async ({ page, baseURL }) => {
  const api = new ApiServer(baseURL!); const { admin } = await company(api);
  await api.serve(page, admin.cookie);
  let asked = 0;
  await page.route("**/api/ws/exports/access", (r) => { asked++; return r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Something went wrong. Please try again." }) }); });
  await start(page);
  await open(page, "/ws/controls"); // two tables, each with an Export
  await page.waitForTimeout(2_000);
  expect(asked).toBe(1);
  await expect(page.getByRole("button", { name: /^Export (Controls|Tests)$/ })).toHaveCount(0); // no permission known: no table Export (the server decides anyway)
  await expect(page.locator("main#content h1").first()).toHaveText(/Controls/);
});
