import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import { runTick } from "@/server/scheduler";
import { ssoEntitled } from "@/server/entitlement";
import type { Account } from "@/server/billing";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { challengeHost, challengeValue, domainClaimBlock, inVerifiedDomain, MAX_COMPANY_DOMAINS, normalDomain, recheckDue, txtProves, UNVERIFY_AFTER } from "@/lib/ssoDomains";

/* SSO phase S1: verified email domains (docs/architecture/SSO_SCIM_PLAN.md section 4.1; migration 0040; SOD_MATRIX section 35; CONTROLS
   AUTH-21). The rules, the routes (plan, who may change them, the DNS proof, first verified wins) and scheduler job 22. Synthetic people,
   companies and domains only (.example). */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71"; const DAY = 86_400_000;
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = ""; let GLOBEX = "";
/** The DNS stand-in: TXT records by name; a name listed in `failing` answers with a server failure. */
let dns = new Map<string, string[][]>(); let failing = new Set<string>();
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); dns = new Map(); failing = new Set();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); GLOBEX = dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    pstore: new MemoryPlatStore(store),
    txt: async (host) => {
      if (failing.has(host)) throw Object.assign(new Error("server failure"), { code: "ESERVFAIL" });
      const r = dns.get(host); if (!r) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return r;
    } };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T>(r: Res) => r.body as T;
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, name: string, tenant = ACME) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  dir.addMember(tenant, id, role);
  return { id, cookie: await signIn(email) };
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  expect(v.status).toBe(200);
  return cookieOf(v);
}
/** The company's billing account on `plan`, as the platform keeps it (written directly, as in vendorQuestions.test.ts). */
async function plan(tenant: string, name: string, status: Account["status"] = "Active") {
  const ps = d.pstore as MemoryPlatStore;
  await ps.tx({ id: null, name: "test", ip: "test" }, clock, async (t) => {
    const acc: Account = { tenantId: tenant, ref: tenant.slice(-4), company: "Test Co", plan: name, cycle: "Monthly", currency: "USD", country: "US", contact: { name: "Robin Vale", email: "robin@company.example" },
      address: "1 Test Street", method: "Invoice and bank transfer", status, nextPeriod: "2027-02-01", createdBy: "test", at: clock };
    const cur = await t.get<Account>("billing-account", tenant);
    if (cur) await t.update("billing-account", tenant, acc, cur.version); else await t.insert("billing-account", tenant, tenant, acc);
  });
}
type View = { id: string; domain: string; status: string; host: string; value: string; failures: number; verifiedAt: number | null };
const list = async (cookie: string) => body<{ entitled: boolean; canEdit: boolean; domains: View[] }>(await call("GET", "team/domains", {}, cookie));
const add = (cookie: string, domain: string) => call("POST", "team/domains", { domain }, cookie);
const publish = (v: View) => dns.set(v.host, [["v=spf1 -all"], [v.value.slice(0, 20), v.value.slice(20)]]); // DNS splits long values; other records are ignored
const log = (action: string) => store.auditLog.filter((x) => x.action === action);

describe("the domain rules (lib/ssoDomains.ts)", () => {
  it("accepts a company domain and refuses free mail, a malformed name, a repeat and too many", () => {
    expect(domainClaimBlock("acme.example", [])).toBeNull();
    expect(domainClaimBlock("gmail.com", [])).toMatch(/public email provider/);
    expect(domainClaimBlock("acme", [])).toMatch(/not an email domain/);
    expect(domainClaimBlock("", [])).toMatch(/Enter a domain/);
    expect(domainClaimBlock("acme.example", ["acme.example"])).toMatch(/already listed/);
    expect(domainClaimBlock("new.example", Array.from({ length: MAX_COMPANY_DOMAINS }, (_, i) => `d${i}.example`))).toMatch(/at most/);
    expect(normalDomain("  @Acme.Example. ")).toBe("acme.example");
  });
  it("finds the proof among other TXT records, joined as DNS splits it, and nothing else", () => {
    expect(challengeHost("acme.example")).toBe("_selvara-challenge.acme.example");
    expect(txtProves([["v=spf1 -all"], ["selvara-domain-", "verification=abc"]], "abc")).toBe(true);
    expect(txtProves([["selvara-domain-verification=abd"]], "abc")).toBe(false);
    expect(challengeValue("abc")).toBe("selvara-domain-verification=abc");
  });
  it("re-checks a verified domain after 7 days, and matches addresses only in verified domains (not subdomains)", () => {
    expect(recheckDue({ status: "Verified", verifiedAt: 0, lastCheckAt: 6 * DAY }, 12 * DAY)).toBe(false);
    expect(recheckDue({ status: "Verified", verifiedAt: 0, lastCheckAt: 6 * DAY }, 13 * DAY)).toBe(true);
    expect(recheckDue({ status: "Pending", verifiedAt: null, lastCheckAt: null }, 99 * DAY)).toBe(false);
    const doms = [{ domain: "acme.example", status: "Verified" as const }, { domain: "acme-labs.example", status: "Pending" as const }];
    expect(inVerifiedDomain("Robin@ACME.example", doms)).toBe(true);
    expect(inVerifiedDomain("robin@mail.acme.example", doms)).toBe(false);
    expect(inVerifiedDomain("robin@acme-labs.example", doms)).toBe(false);
  });
  it("entitles Professional and Enterprise, active or in trial, and nothing without an account", () => {
    const acc = (p: string, status: Account["status"] = "Active") => ({ plan: p, status }) as Account;
    expect(ssoEntitled(acc("Professional"))).toBe(true);
    expect(ssoEntitled(acc("Enterprise", "Trial"))).toBe(true);
    expect(ssoEntitled(acc("Starter"))).toBe(false);
    expect(ssoEntitled(null)).toBe(false);
  });
});

describe("verified domains in Team & Rules (routes)", () => {
  it("is refused on Starter and without a billing account, and says so", async () => {
    const o = await member("owner@acme.example", "admin", "Olive Owner");
    expect(await list(o.cookie)).toEqual({ entitled: false, canEdit: false, domains: [] });
    expect((await add(o.cookie, "acme.example")).status).toBe(403);
    await plan(ACME, "Starter");
    const r = await add(o.cookie, "acme.example"); expect(r.status).toBe(403); expect(error(r)).toMatch(/Professional and Enterprise/);
    expect(dir.domainRows).toHaveLength(0);
  });
  it("lets the Company Owner add a domain with a random record, and refuses free mail, disposable domains and repeats", async () => {
    await plan(ACME, "Professional");
    const o = await member("owner@acme.example", "admin", "Olive Owner");
    const r = await add(o.cookie, "ACME.example"); expect(r.status).toBe(200);
    const v = body<View>(r);
    expect(v).toMatchObject({ domain: "acme.example", status: "Pending", host: "_selvara-challenge.acme.example" });
    expect(v.value).toMatch(/^selvara-domain-verification=[A-Za-z0-9_-]{32}$/);
    expect(log("team.domain.added")[0]).toMatchObject({ actor: "Olive Owner", tenantId: ACME });
    expect((await add(o.cookie, "acme.example")).status).toBe(409);
    expect(error(await add(o.cookie, "gmail.com"))).toMatch(/public email provider/);
    expect(error(await add(o.cookie, "mailinator.com"))).toMatch(/disposable/);
    // a second company's record differs: one company's value never verifies another's
    await plan(GLOBEX, "Enterprise"); const g = await member("admin@globex.example", "admin", "Gale Globex", GLOBEX);
    const gv = body<View>(await add(g.cookie, "acme.example")); expect(gv.value).not.toBe(v.value);
  });
  it("lets other admins read but not change them, and refuses members", async () => {
    await plan(ACME, "Enterprise");
    const o = await member("owner@acme.example", "admin", "Olive Owner");
    const a = await member("second@acme.example", "admin", "Sam Second");
    const m = await member("member@acme.example", "member", "Mo Member");
    await add(o.cookie, "acme.example");
    const seen = await list(a.cookie); expect(seen.canEdit).toBe(false); expect(seen.domains).toHaveLength(1);
    const r = await add(a.cookie, "acme-labs.example"); expect(r.status).toBe(403);
    expect((await call("POST", `team/domains/${seen.domains[0].id}/verify`, {}, a.cookie)).status).toBe(403);
    expect((await call("DELETE", `team/domains/${seen.domains[0].id}`, {}, a.cookie)).status).toBe(403);
    expect((await call("GET", "team/domains", {}, m.cookie)).status).toBe(403);
    // delegated by the Company Owner, the second admin may change them
    expect((await call("POST", "team/governance/delegates", { userId: a.id, delegated: true }, o.cookie)).status).toBe(200);
    expect((await add(a.cookie, "acme-labs.example")).status).toBe(200);
  });
  it("verifies only when the record is published, and says when DNS did not answer", async () => {
    await plan(ACME, "Professional");
    const o = await member("owner@acme.example", "admin", "Olive Owner");
    const v = body<View>(await add(o.cookie, "acme.example"));
    const miss = await call("POST", `team/domains/${v.id}/verify`, {}, o.cookie); expect(miss.status).toBe(409); expect(error(miss)).toMatch(/No matching TXT record/);
    dns.set(v.host, [["selvara-domain-verification=someone-elses-value-0000000"]]);
    expect((await call("POST", `team/domains/${v.id}/verify`, {}, o.cookie)).status).toBe(409);
    failing.add(v.host);
    expect((await call("POST", `team/domains/${v.id}/verify`, {}, o.cookie)).status).toBe(503);
    failing.clear(); publish(v);
    const ok = await call("POST", `team/domains/${v.id}/verify`, {}, o.cookie); expect(ok.status).toBe(200);
    expect(body<View>(ok)).toMatchObject({ status: "Verified", verifiedAt: clock });
    expect(log("team.domain.verified")).toHaveLength(1);
    expect((await list(o.cookie)).domains[0].status).toBe("Verified");
  });
  it("keeps a domain verified by one company only: the first wins, the second is told to contact support", async () => {
    await plan(ACME, "Professional"); await plan(GLOBEX, "Professional");
    const o = await member("owner@acme.example", "admin", "Olive Owner");
    const g = await member("admin@globex.example", "admin", "Gale Globex", GLOBEX);
    const a = body<View>(await add(o.cookie, "shared.example")); const b = body<View>(await add(g.cookie, "shared.example"));
    publish(a); expect((await call("POST", `team/domains/${a.id}/verify`, {}, o.cookie)).status).toBe(200);
    publish(b); // both records published at once: Globex still cannot take it
    const r = await call("POST", `team/domains/${b.id}/verify`, {}, g.cookie); expect(r.status).toBe(409); expect(error(r)).toMatch(/verified by another company.*Selvara support/);
    expect(log("team.domain.verify_refused")[0]).toMatchObject({ tenantId: GLOBEX });
    expect((await list(g.cookie)).domains[0].status).toBe("Pending");
    // once Acme removes it, Globex may verify it
    expect((await call("DELETE", `team/domains/${a.id}`, {}, o.cookie)).status).toBe(200);
    expect(log("team.domain.removed")[0].target).toBe("shared.example (was Verified)");
    expect((await call("POST", `team/domains/${b.id}/verify`, {}, g.cookie)).status).toBe(200);
    // Globex's admins never see Acme's domains
    expect((await list(g.cookie)).domains.map((x) => x.domain)).toEqual(["shared.example"]);
    expect((await call("DELETE", `team/domains/${a.id}`, {}, g.cookie)).status).toBe(404);
  });
});

describe("scheduler job 22: weekly re-check", () => {
  it("counts missing records once a week, unverifies on the third and tells the admins; a DNS failure counts nothing", async () => {
    await plan(ACME, "Professional");
    const o = await member("owner@acme.example", "admin", "Olive Owner");
    const v = body<View>(await add(o.cookie, "acme.example")); publish(v);
    expect((await call("POST", `team/domains/${v.id}/verify`, {}, o.cookie)).status).toBe(200);
    const tick = () => runTick(d, ["domain-recheck"]);
    clock += 3 * DAY; await tick(); expect(dir.domainRows[0].lastCheckAt).toBeGreaterThan(0); // not due yet: unchanged since Verify
    const checked = dir.domainRows[0].lastCheckAt;
    clock += 5 * DAY; await tick(); expect(dir.domainRows[0].lastCheckAt).toBeGreaterThan(checked!); expect(dir.domainRows[0].failures).toBe(0); // still published
    dns.clear();
    clock += 7 * DAY; await tick(); expect(dir.domainRows[0]).toMatchObject({ status: "Verified", failures: 1 });
    expect(log("team.domain.check_failed")[0]).toMatchObject({ actor: "System", tenantId: ACME });
    failing.add(v.host); clock += 7 * DAY; await tick(); expect(dir.domainRows[0].failures).toBe(1); failing.clear();
    clock += 1 * DAY; await tick(); expect(dir.domainRows[0].failures).toBe(2);
    expect(store.notices.filter((n) => n.text.includes("acme.example"))).toHaveLength(0);
    clock += 7 * DAY; await tick();
    expect(dir.domainRows[0]).toMatchObject({ status: "Unverified", failures: 0, verifiedAt: null });
    expect(log("team.domain.unverified")[0].target).toMatch(new RegExp(`missing ${UNVERIFY_AFTER} weeks in a row`));
    expect(store.notices.filter((n) => n.userId === o.id && n.text.includes("acme.example is no longer verified"))).toHaveLength(1);
    // published again, Verify restores it (weeks later: the owner signs in again)
    publish(v); expect((await call("POST", `team/domains/${v.id}/verify`, {}, await signIn("owner@acme.example"))).status).toBe(200);
    expect(log("team.domain.verified")).toHaveLength(2);
  });
});
