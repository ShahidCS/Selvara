import { Readable } from "node:stream";
import type { NextApiRequest, NextApiResponse } from "next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE, handle, ROUTES, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { COMPANY_CHANGED, companyTag, PAGE_OUTDATED, PLATFORM_TAG } from "@/lib/companyHeader";
import api from "@/pages/api/[...path]";

/* A page acts only in the company it was loaded for (docs/security/CONTROLS.md ACC-13). Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
const env = vi.hoisted(() => ({ d: null as unknown }));
vi.mock("@/server/env", () => ({ deps: () => env.d, clientAddress: () => "198.51.100.7" }));

let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = ""; let GLOBEX = "";
beforeEach(() => {
  clock = 1_800_000_000_000; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); ws = new MemoryWsStore(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co"); GLOBEX = dir.addCompany("globex-uk", "Globex Test Ltd");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
  env.d = d; vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
/** `company` as the API route sets it: a value, null when the request did not say, undefined for a call made inside the server. */
const call = (method: string, path: string, body: Record<string, unknown>, cookie?: string, company?: string | null): Promise<Res> => handle(d, {
  method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, ...(company === undefined ? {} : { company }),
  headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
async function person(email: string, name: string, join: (id: string) => void) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); join(id);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(auth.secretOf(email)!, clock) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const jordanIn = () => person("jordan@acme.example", "Jordan Avery", (id) => { dir.addMember(ACME, id, "admin"); dir.addMember(GLOBEX, id, "admin"); });
/** Signed in at Acme, then switched to Globex (as another tab of the same browser does): the page still shows Acme. */
async function switched() {
  const j = await jordanIn(); const at = ((await call("GET", "auth/session", {}, j.cookie)).body as { company: { ref: string } }).company.ref;
  const other = at === "acme-eu" ? "globex-uk" : "acme-eu";
  expect((await call("POST", "auth/company", { company: other }, j.cookie, companyTag(at))).status).toBe(200);
  return { ...j, was: at, now: other };
}
const RISK = { title: "Written in the other tab", score: 4 };
const titles = async (cookie: string) => ((await call("GET", "ws/data/risk", {}, cookie)).body as { risks: { title: string }[] }).risks.map((r) => r.title);

describe("the page's company and the session's company", () => {
  it("refuses a change from a page of another company, with nothing written in either company, and says so once in the monitoring log", async () => {
    const j = await switched(); const before = store.auditLog.length;
    const out = await call("POST", "ws/risks", RISK, j.cookie, companyTag(j.was));
    expect(out.status).toBe(409); expect((out.body as { code: string }).code).toBe(COMPANY_CHANGED);
    expect(JSON.stringify(out.body)).not.toMatch(new RegExp(j.now, "i")); // the answer does not say which company the session is in
    expect(store.auditLog.length).toBe(before); expect(await titles(j.cookie)).toEqual([]);
    await call("POST", "auth/company", { company: j.was }, j.cookie, companyTag(j.was)); expect(await titles(j.cookie)).toEqual([]);
    const lines = vi.mocked(console.warn).mock.calls.map((c) => String(c[0])).filter((x) => x.includes("session.company.mismatch"));
    expect(lines).toHaveLength(1); expect(lines[0]).toContain('"route":"POST ws/risks"');
  });
  it("refuses a read too, so one page never mixes two companies' records, and lets the current page go on", async () => {
    const j = await switched();
    for (const path of ["ws/data/risk", "ws/members", "me/notices", "team/members"]) {
      const out = await call("GET", path, {}, j.cookie, companyTag(j.was)); expect([path, out.status]).toEqual([path, 409]); expect((out.body as { code: string }).code).toBe(COMPANY_CHANGED);
      expect((await call("GET", path, {}, j.cookie, companyTag(j.now))).status).toBe(200);
    }
    expect((await call("POST", "ws/risks", RISK, j.cookie, companyTag(j.now))).status).toBeLessThan(300);
    expect(await titles(j.cookie)).toEqual([RISK.title]);
  });
  it("the header never opens anything: naming a company the person is not in, or is not signed in to, is only refused", async () => {
    const j = await jordanIn(); dir.addCompany("initech", "Initech Test Inc");
    expect((await call("GET", "ws/data/risk", {}, j.cookie, companyTag("initech"))).status).toBe(409);
    expect((await call("GET", "ws/data/risk", {}, j.cookie, PLATFORM_TAG)).status).toBe(409);
    expect((await call("GET", "ws/data/risk", {}, undefined, companyTag("acme-eu"))).status).toBe(401);
  });
  it("a change that does not say which company its page shows is refused with a message to reload; a plain link to a file or a read still works", async () => {
    const j = await jordanIn();
    const out = await call("POST", "ws/risks", RISK, j.cookie, null);
    expect(out.status).toBe(409); expect(out.body).toMatchObject({ code: PAGE_OUTDATED, error: expect.stringMatching(/nothing was saved.*reload the page/i) });
    expect((await call("PUT", "me/tours", { mode: "off" }, j.cookie, null)).status).toBe(409);
    // its own monitoring event: no company differs
    const events = vi.mocked(console.warn).mock.calls.map((c) => String(c[0])).filter((x) => /session\.(page|company)\./.test(x));
    expect(events).toHaveLength(2); expect(events.every((x) => x.includes("session.page.outdated"))).toBe(true);
    expect((await call("GET", "ws/data/risk", {}, j.cookie, null)).status).toBe(200); expect(await titles(j.cookie)).toEqual([]);
  });
  it("signing in, the session, switching company and signing out never need it", async () => {
    const j = await switched();
    expect((await call("GET", "auth/session", {}, j.cookie, companyTag(j.was))).body).toMatchObject({ company: { ref: j.now } });
    expect((await call("POST", "auth/company", { company: j.was }, j.cookie, null)).status).toBe(200);
    expect((await call("POST", "auth/sign-out", {}, j.cookie, null)).status).toBe(204);
    expect((await call("GET", "auth/session", {}, j.cookie, null)).status).toBe(401);
  });
  it("routes with their own credential are not affected: the company API, SCIM, webhooks, the vendor portal, the Trust Center, scheduled jobs and CSP reports", async () => {
    for (const k of Object.keys(ROUTES).filter((x) => /^\w+ (v1|scim|cron|trust-public|vendor-portal|billing|csp-report|system)(\/|$)/.test(x))) {
      const [method, p] = k.split(" "); const out = await call(method, p.replace(/:\w+/g, "x"), {}, undefined, null);
      expect([k, (out.body as { code?: string } | undefined)?.code]).toEqual([k, undefined]);
    }
  });
  it("platform staff: a page of the platform keeps working, and a page of one company's support session acts in no other", async () => {
    const j = await person("jordan@acme.example", "Jordan Avery", (id) => dir.addMember(ACME, id, "admin"));
    const g = await person("casey@globex.example", "Casey Morgan", (id) => dir.addMember(GLOBEX, id, "admin"));
    const sam = await person("sam@platform.example", "Sam Hayes", (id) => { dir.staff.set(id, "support"); });
    for (const c of [j.cookie, g.cookie]) expect((await call("POST", "team/support/grants", { reason: "Help with the SSO setup, ticket 88", hours: 1 }, c)).status).toBe(200);
    const open = (ref: string) => call("POST", "admin/support/open", { ref, reason: "Customer asked for help with SSO", ticket: "SUP-77", minutes: 30 }, sam.cookie, PLATFORM_TAG);
    expect((await open("acme-eu")).status).toBe(200);
    expect((await call("GET", "admin/support/view/members", {}, sam.cookie, companyTag("acme-eu"))).status).toBe(200);
    // another tab ends that session and opens one on another company
    expect((await call("POST", "admin/support/close", {}, sam.cookie, companyTag("acme-eu"))).status).toBe(204); expect((await open("globex-uk")).status).toBe(200);
    const views = () => store.auditLog.filter((x) => x.tenantId === GLOBEX && x.action === "support.viewed").length;
    const old = await call("GET", "admin/support/view/members", {}, sam.cookie, companyTag("acme-eu"));
    expect(old.status).toBe(409); expect((old.body as { code: string }).code).toBe(COMPANY_CHANGED); expect(views()).toBe(0);
    expect((await call("POST", "admin/support/close", {}, sam.cookie, companyTag("acme-eu"))).status).toBe(409);
    expect((await call("GET", "admin/support/view/members", {}, sam.cookie, companyTag("globex-uk"))).status).toBe(200);
    expect((await call("GET", "admin/support", {}, sam.cookie, companyTag("globex-uk"))).status).toBe(409); // a workspace page's request in a platform session
  });
});

describe("the API route", () => {
  const send = async (method: string, path: string, body: unknown, headers: Record<string, string>) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
      method, url: `/api/${path}`, query: { path: path.split("/") }, headers: { origin: ORIGIN, "content-type": "application/json", ...headers }, socket: { remoteAddress: "198.51.100.7" } });
    const out = { status: 0, body: undefined as unknown };
    const res = { setHeader: () => res, status: (n: number) => { out.status = n; return res; }, json: (b: unknown) => { out.body = b; return res; }, end: () => res };
    await api(req as unknown as NextApiRequest, res as unknown as NextApiResponse); return out;
  };
  it("passes the page's company on, and says when a request did not name one", async () => {
    const j = await switched(); const cookie = `${COOKIE}=${j.cookie}`;
    expect(await send("POST", "ws/risks", RISK, { cookie })).toMatchObject({ status: 409, body: { code: PAGE_OUTDATED } });
    expect(await send("POST", "ws/risks", RISK, { cookie, "x-selvara-company": companyTag(j.was) })).toMatchObject({ status: 409, body: { code: COMPANY_CHANGED } });
    expect((await send("POST", "ws/risks", RISK, { cookie, "x-selvara-company": companyTag(j.now) })).status).toBeLessThan(300);
    expect((await send("GET", "ws/data/risk", undefined, { cookie })).status).toBe(200);
  });
});
