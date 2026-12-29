/* API-mode e2e harness: the real server code (src/server, `handle`) with the in-memory stand-ins the unit tests use (MemoryAuth, MemoryStore,
   MemoryWsStore, the memory directory and platform), run inside the Playwright worker. The browser's /api requests are answered by it through
   page.route, so the production build's screens (NEXT_PUBLIC_API_MODE=http) are exercised against the real routes, their checks and their
   answers' shapes, with no database, no Supabase and no secret. Test-only: never imported by the app. Synthetic people and company only. */
import { expect, type Page, type Route } from "@playwright/test";
import { COOKIE, handle, queryOf, type Req } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { approvePurpose } from "@/lib/privilegedRequests";
import { COMPANY_HEADER } from "@/lib/companyHeader";

export const PW = "Lantern-orbit-Quince-71";
export interface Failure { method: string; path: string; status: number; error: string }
/** A full load in a fresh browser goes through the sign-in page (the server confirms the session) on to the role's start page, sometimes
 *  twice. Waits until the address has left the sign-in page and stayed the same for a second, so a navigation the test makes next is not
 *  overtaken by a redirect that was already on its way (it made the export-permission test fail about half the time). */
export async function settle(page: Page) {
  let last = ""; let since = Date.now();
  await expect.poll(() => {
    const u = page.url(); if (u !== last) { last = u; since = Date.now(); }
    return !new URL(u).pathname.startsWith("/login") && Date.now() - since >= 1_000;
  }, { timeout: 60_000, intervals: [200] }).toBe(true);
}

/** BP-029: the "Confirm it's you" prompt of a privileged approval or a role or duty change: the password and a fresh authenticator code.
 *  The prompt opens on the server's 403, which the browser logs: given the page's collected `errors`, exactly that one line is taken out. */
export async function confirmItsYou(page: Page, api: ApiServer, email: string, errors?: string[]) {
  const dlg = page.getByRole("dialog", { name: "Confirm it's you" });
  await expect(dlg).toBeVisible({ timeout: 30_000 });
  if (errors) {
    const at = () => errors.findIndex((x) => /status of 403/.test(x));
    await expect.poll(at).toBeGreaterThanOrEqual(0); errors.splice(at(), 1);
  }
  await dlg.getByLabel("Password").fill(PW);
  await dlg.getByLabel("Authentication code").fill(await api.code(email));
  await dlg.getByRole("button", { name: /^Confirm and (approve|continue)$/ }).click();
  await expect(dlg).toHaveCount(0, { timeout: 15_000 });
}

export class ApiServer {
  readonly d: Deps; readonly auth: MemoryAuth; readonly store: MemoryStore; readonly dir: MemoryDirectory; readonly company: string;
  /** Answers of 500 and above (and 4xx on reads), newest last: a screen that failed to load names its request here. */
  readonly failures: Failure[] = [];
  private lastStep = new Map<string, number>();
  constructor(readonly origin: string) {
    this.auth = new MemoryAuth(); this.store = new MemoryStore(); this.dir = new MemoryDirectory(this.store);
    const plat = new MemoryPlatform(this.store, this.dir);
    this.company = this.dir.addCompany("northwind", "Northwind Payments");
    const host = new URL(origin).hostname;
    this.d = { auth: this.auth, store: this.store, dir: this.dir, plat, sup: new MemorySupport(this.store, this.dir, plat), ws: new MemoryWsStore(this.store), files: new MemoryFileStore(),
      site: { origin, rpId: host }, secret: "e2e-harness-secret-not-a-real-one-0123456789", now: () => Date.now(), mail: null, payments: null, cronSecret: null };
  }
  async call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, headers: Record<string, string> = {}, extra: Record<string, string> = {}, company?: string | null) {
    const r: Req = { method, ...(company === undefined ? {} : { company }), path: path.split("?")[0].split("/").filter(Boolean).map(decodeURIComponent), query: queryOf(path), body, ip: "198.51.100.7", cookies: { ...extra, ...(cookie ? { [COOKIE]: cookie } : {}) },
      headers: { origin: this.origin, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140", ...headers } };
    return handle(this.d, r);
  }
  /** Sends a file's bytes to an upload route, as the browser does. */
  async upload(path: string, name: string, bytes: Uint8Array, cookie: string) {
    return handle(this.d, { method: "POST", path: path.split("/").filter(Boolean), body: { name }, raw: bytes, ip: "198.51.100.7", cookies: { [COOKIE]: cookie }, headers: { origin: this.origin, "content-type": "application/octet-stream", "user-agent": "Mozilla/5.0 Chrome/140" } });
  }
  /** The authenticator code now (codes are single use: a second sign-in in the same 30 seconds waits for the next one). */
  /** WS1: public, for a step-up in the tests (password and this code). */
  async code(email: string) {
    let step = Math.floor(Date.now() / 30_000);
    while ((this.lastStep.get(email) ?? -1) >= step) { await new Promise((r) => setTimeout(r, 1_000)); step = Math.floor(Date.now() / 30_000); }
    this.lastStep.set(email, step); return totpAt(this.auth.secretOf(email)!, Date.now());
  }
  /** BP-029: approves a privileged request through the routes, with the fresh confirmation it asks for. */
  async approve(path: string, id: string, reason: string, email: string, cookie: string) {
    const c = await this.call("POST", "me/step-up", { purpose: approvePurpose(id), method: "totp", password: PW, code: await this.code(email) }, cookie);
    return this.call("POST", `${path}/${id}/approve`, { reason, stepUp: (c.body as { token?: string }).token }, cookie);
  }
  /** A member of the company (or of another one) with this role, signed in: returns the session cookie's value. */
  async member(email: string, role: string, person: string, company = this.company): Promise<{ id: string; cookie: string }> {
    const id = await this.auth.createUser(email, PW, person); await this.auth.confirmUser(id);
    await this.store.insertProfile({ id, email, person, status: "Active", requestedAt: Date.now() }); this.dir.addMember(company, id, role);
    const st = await this.call("POST", "auth/sign-in", { email, password: PW });
    const v = await this.call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await this.code(email) });
    const cookie = v.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1];
    if (!cookie) throw new Error(`sign-in failed for ${email}: ${v.status} ${JSON.stringify(v.body)}`);
    return { id, cookie };
  }
  /** Answers this page's /api requests from the in-process server, as `cookie`'s session (a cookie the server sets replaces it). */
  async serve(page: Page, cookie: string) {
    let jar = cookie; const others: Record<string, string> = {}; // SSO phase S2b: the single sign-on binding cookie (Path=/api/auth/sso) goes back too
    await page.route("**/api/**", async (route: Route) => {
      const req = route.request(); const url = new URL(req.url());
      const path = url.pathname.replace(/^\/api\//, "") + url.search; // paging phase 2: the query string goes along (call() splits it off the path)
      let body: Record<string, unknown> = {};
      const raw = req.postData();
      if (raw) { try { const v = JSON.parse(raw); body = v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { body = {}; } }
      const h = await req.allHeaders();
      const out = await this.call(req.method(), path, body, jar, { "content-type": h["content-type"] ?? "application/json", ...(h["x-time-zone"] ? { "x-time-zone": h["x-time-zone"] } : {}), ...(h["x-record-version"] ? { "x-record-version": h["x-record-version"] } : {}) }, path.startsWith("auth/sso/") ? others : {},
        h[COMPANY_HEADER.toLowerCase()] ?? null); // the company the page was loaded for, as the API route passes it on (pages/api/[...path].ts)
      for (const c of out.cookies ?? []) {
        const m = c.match(new RegExp(`^${COOKIE}=([^;]*)`)); if (m) { jar = m[1]; continue; }
        const o = c.match(/^([A-Za-z_]+)=([^;]*)/); if (o) { if (o[2] && !/Max-Age=0\b/.test(c)) others[o[1]] = o[2]; else delete others[o[1]]; }
      }
      if (out.status >= 500 || (req.method() === "GET" && out.status >= 400)) this.failures.push({ method: req.method(), path, status: out.status, error: JSON.stringify(out.body ?? null).slice(0, 300) });
      if (out.bytes) { await route.fulfill({ status: out.status, headers: out.headers, body: Buffer.from(out.bytes) }); return; }
      await route.fulfill({ status: out.status, headers: { "content-type": "application/json", "cache-control": "no-store", ...(out.headers ?? {}) }, body: out.body === undefined ? "" : JSON.stringify(out.body) });
    });
  }
}
