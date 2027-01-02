import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import { REFERENCE_PRICES, type Account } from "@/server/billing";
import type { Deps } from "@/server/types";
import { audited } from "@/server/scim";
import { totpAt } from "@/lib/totp";
import { withSetting, type SettingValue } from "@/lib/governance";
import { applyGroupPatch, applyPatch, dutyPlan, ipAllowed, mappingBlock, mappingDutiesBlock, parseFilter, parseGroupFilter, rolesFromGroups, SCIM_PATCH, tokenRequestBlock, userInput, type UserInput } from "@/lib/scim";

/* SSO phase S4: SCIM 2.0 Users (docs/architecture/SSO_SCIM_PLAN.md section 4.7; lib/scim.ts; server/scim.ts; SOD_MATRIX section 36; CONTROLS
   AUTH-22). The rules, the token's life (plan, who asks, a second admin, shown once, revoked), and the protocol: verified domains only, a new
   person as Member, deactivation as offboarding, the last two admins, privileged and bulk changes held. Synthetic people and domains only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
let dns = new Map<string, string[][]>();
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); dns = new Map();
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock,
    pstore: new MemoryPlatStore(store), txt: async (host) => { const r = dns.get(host); if (!r) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); return r; } };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
/** A call from the identity provider: a bearer token, SCIM's own content type, no cookie and no origin. */
async function scim(method: string, path: string, token: string, body: Record<string, unknown> = {}, extra: { type?: string | null; ip?: string; query?: Record<string, string[]> } = {}): Promise<Res> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` }; const type = extra.type === undefined ? "application/scim+json" : extra.type; if (type) headers["content-type"] = type;
  const [p, qs] = path.split("?"); const query: Record<string, string[]> = extra.query ?? {};
  if (qs) for (const [k, v] of new URLSearchParams(qs)) (query[k] ??= []).push(v);
  return handle(d, { method, path: ["scim", "v2", ...p.split("/").filter(Boolean)], body, ip: extra.ip ?? "203.0.113.9", cookies: {}, headers, query });
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const body = <T>(r: Res) => r.body as T;
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
const detail = (r: Res) => (r.body as { detail?: string }).detail ?? "";
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, name: string) {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock });
  dir.addMember(ACME, id, role);
  return { id, cookie: await signIn(email) };
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: body<{ ticket: string }>(st).ticket, code: await code(email) });
  expect(v.status).toBe(200);
  return cookieOf(v);
}
async function plan(name: string) {
  const ps = d.pstore as MemoryPlatStore;
  await ps.tx({ id: null, name: "test", ip: "test" }, clock, async (t) => {
    const acc: Account = { tenantId: ACME, ref: ACME.slice(-4), company: "Acme Test Co", plan: name, cycle: "Monthly", currency: "USD", country: "US", contact: { name: "Robin Vale", email: "robin@company.example" },
      address: "1 Test Street", method: "Invoice and bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: clock };
    const cur = await t.get<Account>("billing-account", ACME);
    if (cur) await t.update("billing-account", ACME, acc, cur.version); else await t.insert("billing-account", ACME, ACME, acc);
  });
}
/** A company setting, written directly (its own route and four-eyes are tested in governanceSettings.test.ts). */
async function setting(key: string, v: SettingValue) {
  const cur = (await dir.governanceOf(ACME)).company;
  await dir.setGovernance(ACME, "", withSetting(cur, key, v, { by: "test", byId: "" }, clock), clock, { at: clock, actor: "test", action: "governance.set", target: key, cat: "Access", space: "ws", ip: "test", tenantId: ACME });
}
async function verifyDomain(cookie: string, domain: string) {
  const v = body<{ id: string; host: string; value: string }>(await call("POST", "team/domains", { domain }, cookie));
  dns.set(v.host, [[v.value]]);
  expect((await call("POST", `team/domains/${v.id}/verify`, {}, cookie)).status).toBe(200);
}
type Tok = { id: string; status: string; approvalId?: string; revealable: boolean };
const data = async (cookie: string) => body<{ entitled: boolean; canEdit: boolean; enabled: boolean; tokens: Tok[]; held: { id: string; userId: string; why: string }[]; baseUrl: string }>(await call("GET", "ws/data/scim", {}, cookie));
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const memberOf = async (id: string) => (await dir.members(ACME, "")).find((m) => m.userId === id);

/** The usual setup: Professional plan, a verified domain, provisioning on, a token issued by the owner (Jordan) and approved by Casey. */
async function ready() {
  await plan("Professional");
  const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee"); const casey = await member("casey@acme-sso.example", "admin", "Casey Moss");
  await verifyDomain(jordan.cookie, "acme-sso.example"); await setting("scim.enabled", "on");
  const token = await issue(jordan.cookie, casey.cookie);
  return { jordan, casey, token };
}
async function issue(requester: string, approver: string, label = "Identity provider") {
  const req = await call("POST", "ws/scim-tokens", { label, days: 90, ips: [] }, requester); expect(req.status).toBe(200);
  const id = body<{ id: string }>(req).id; const ap = (await data(requester)).tokens.find((t) => t.id === id)!.approvalId!;
  expect((await call("POST", `ws/four-eyes/${ap}/approve`, { reason: "Approved for the identity provider set-up" }, approver)).status).toBe(200);
  return body<{ full: string }>(await call("POST", `ws/scim-tokens/${id}/reveal`, {}, requester)).full;
}
const newUser = (userName: string, extra: Record<string, unknown> = {}) => ({ schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"], userName, name: { givenName: "Avery", familyName: "Stone" }, active: true, ...extra });
const deactivateOkta = { schemas: [SCIM_PATCH], Operations: [{ op: "replace", value: { active: false } }] };

describe("the SCIM rules (lib/scim.ts)", () => {
  it("answers only userName and externalId equality filters", () => {
    expect(parseFilter(undefined)).toBeNull();
    expect(parseFilter('userName eq "Avery@Acme.example"')).toEqual({ attr: "userName", value: "Avery@Acme.example" });
    expect(parseFilter('externalId eq "00u1"')).toEqual({ attr: "externalId", value: "00u1" });
    expect(parseFilter('emails[type eq "work"].value eq "a@b.example"')).toEqual({ attr: "userName", value: "a@b.example" });
    for (const bad of ['userName co "a"', 'displayName eq "x"', 'userName eq "a" or userName eq "b"', "userName eq a"]) expect(parseFilter(bad)).toBe("invalid");
  });
  it("checks a user and applies Okta's and Microsoft Entra's PATCH forms", () => {
    const u = userInput({ userName: " Avery@ACME.example ", name: { givenName: "Avery", familyName: "Stone" } }) as UserInput;
    expect(u).toEqual({ userName: "avery@acme.example", externalId: null, givenName: "Avery", familyName: "Stone", displayName: "Avery Stone", active: true });
    expect(userInput({ userName: "not an email" })).toMatch(/work email/);
    expect(userInput({ userName: "a@acme.example", active: "maybe" })).toMatch(/true or false/);
    expect(applyPatch(u, deactivateOkta)).toEqual({ ...u, active: false });
    expect(applyPatch(u, { schemas: [SCIM_PATCH], Operations: [{ op: "Replace", path: "active", value: "False" }, { op: "Add", path: "name.familyName", value: "Reed" }] })).toEqual({ ...u, active: false, familyName: "Reed" });
    expect(applyPatch(u, { schemas: [SCIM_PATCH], Operations: [{ op: "replace", path: "userName", value: "other@acme.example" }] })).toBe("mutability");
    expect(applyPatch(u, { schemas: [SCIM_PATCH], Operations: [{ op: "replace", path: "title", value: "Analyst" }] })).toEqual(u); // not kept: ignored
    expect(applyPatch(u, { Operations: [] })).toMatch(/PatchOp/);
    expect(applyPatch(u, { schemas: [SCIM_PATCH], Operations: [{ op: "move" }] })).toMatch(/Unsupported/);
  });
  it("checks a token request and its source addresses", () => {
    expect(tokenRequestBlock("Okta", 90, [])).toBeNull();
    expect(tokenRequestBlock("", 90, [])).toMatch(/label/);
    expect(tokenRequestBlock("Okta", 30, [])).toMatch(/90, 180, 365/);
    expect(tokenRequestBlock("Okta", 90, ["203.0.113.0/24", "198.51.100.7"])).toBeNull();
    expect(tokenRequestBlock("Okta", 90, ["203.0.113.5/24"])).toMatch(/host bits must be zero/);
    // gap G3: wider IPv4 networks up to /16, and IPv6 up to /32
    expect(tokenRequestBlock("Okta", 90, ["2001:db8::1", "198.51.96.0/20", "2001:db8:1200::/40", "203.0.0.0/16"])).toBeNull();
    expect(tokenRequestBlock("Okta", 90, ["198.0.0.0/15"])).toMatch(/too wide: an IPv4 network is at most \/16/);
    expect(tokenRequestBlock("Okta", 90, ["2001::/16"])).toMatch(/too wide: an IPv6 network is at most \/32/);
    expect(tokenRequestBlock("Okta", 90, ["0.0.0.0/0"])).toMatch(/too wide/);
    expect(tokenRequestBlock("Okta", 90, ["2001:db8::1::2"])).toMatch(/not an IPv4 or IPv6/);
    expect(tokenRequestBlock("Okta", 90, ["198.51.100.07"])).toMatch(/not an IPv4 or IPv6/);
    expect(ipAllowed(["198.51.96.0/20"], "198.51.111.250")).toBe(true);
    expect(ipAllowed(["198.51.96.0/20"], "198.51.112.1")).toBe(false);
    expect(ipAllowed(["2001:db8:1200::/40"], "2001:db8:12ff:ffff::9")).toBe(true);
    expect(ipAllowed(["2001:db8:1200::/40"], "2001:db8:1300::1")).toBe(false);
    expect(ipAllowed(["2001:db8::1"], "2001:0db8:0000:0000:0000:0000:0000:0001")).toBe(true);
    expect(ipAllowed(["203.0.113.0/24"], "::ffff:203.0.113.9")).toBe(true); // IPv4-mapped, as a dual-stack server reports it
    expect(ipAllowed(["203.0.113.0/24"], "2001:db8::cb00:7109")).toBe(false); // IPv6 never matches an IPv4 entry
    expect(ipAllowed(["203.0.113.0/24"], "not-an-address")).toBe(false);
    expect(ipAllowed([], "203.0.113.9")).toBe(true);
    expect(ipAllowed(["203.0.113.0/24"], "203.0.113.9")).toBe(true);
    expect(ipAllowed(["203.0.113.0/24"], "203.0.114.9")).toBe(false);
    expect(ipAllowed(["198.51.100.7"], "198.51.100.8")).toBe(false);
  });
});

describe("SCIM tokens (Team & Rules › Provisioning)", () => {
  it("needs a plan with SSO and the Company Owner or a delegate; a second admin approves; shown once to the requester", async () => {
    const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee"); const casey = await member("casey@acme-sso.example", "admin", "Casey Moss");
    expect((await call("POST", "ws/scim-tokens", { label: "Okta", days: 90 }, jordan.cookie)).status).toBe(403); // Starter: no SSO
    await plan("Professional");
    expect(error(await call("POST", "ws/scim-tokens", { label: "Okta", days: 90 }, casey.cookie))).toMatch(/Company Owner/); // not the owner, not delegated
    const req = await call("POST", "ws/scim-tokens", { label: "Okta", days: 90 }, jordan.cookie); const id = body<{ id: string }>(req).id;
    const ap = (await data(jordan.cookie)).tokens[0].approvalId!;
    expect((await call("POST", `ws/four-eyes/${ap}/approve`, { reason: "Approving my own request now" }, jordan.cookie)).status).toBe(403); // never self-approve
    expect((await call("POST", `ws/four-eyes/${ap}/approve`, { reason: "Approved for the identity provider set-up" }, casey.cookie)).status).toBe(200);
    expect((await call("POST", `ws/scim-tokens/${id}/reveal`, {}, casey.cookie)).status).toBe(403); // the approver never sees it
    const full = body<{ full: string }>(await call("POST", `ws/scim-tokens/${id}/reveal`, {}, jordan.cookie)).full;
    expect(full).toMatch(/^scim_acme-eu_s\d+_[A-Za-z0-9_-]{43}$/);
    expect((await call("POST", `ws/scim-tokens/${id}/reveal`, {}, jordan.cookie)).status).toBe(400); // once
    expect(JSON.stringify(await data(jordan.cookie))).not.toContain(full.slice(-43));
    expect(log("scim.token.revealed")).toHaveLength(1);
    // at most two, requests included
    await call("POST", "ws/scim-tokens", { label: "Entra", days: 180 }, jordan.cookie);
    expect(error(await call("POST", "ws/scim-tokens", { label: "Third", days: 365 }, jordan.cookie))).toMatch(/at most 2/);
  });
  it("is refused when provisioning is off, from another address, after revoking and after it expires", async () => {
    const { jordan, token } = await ready();
    expect((await scim("GET", "Users", "scim_acme-eu_s1_" + "A".repeat(43))).status).toBe(401);
    expect((await scim("GET", "Users", token)).status).toBe(200);
    await setting("scim.enabled", "off");
    expect(detail(await scim("GET", "Users", token))).toMatch(/turned off/);
    await setting("scim.enabled", "on");
    const id = (await data(jordan.cookie)).tokens[0].id;
    expect((await call("POST", `ws/scim-tokens/${id}/revoke`, {}, jordan.cookie)).status).toBe(200);
    expect((await scim("GET", "Users", token)).status).toBe(401);
  });
  it("limits a token to its source addresses", async () => {
    await plan("Professional");
    const jordan = await member("jordan@acme-sso.example", "admin", "Jordan Lee"); const casey = await member("casey@acme-sso.example", "admin", "Casey Moss");
    await setting("scim.enabled", "on");
    const req = await call("POST", "ws/scim-tokens", { label: "Okta", days: 90, ips: ["203.0.113.0/24"] }, jordan.cookie); const id = body<{ id: string }>(req).id;
    await call("POST", `ws/four-eyes/${(await data(jordan.cookie)).tokens[0].approvalId}/approve`, { reason: "Approved for the identity provider set-up" }, casey.cookie);
    const full = body<{ full: string }>(await call("POST", `ws/scim-tokens/${id}/reveal`, {}, jordan.cookie)).full;
    expect((await scim("GET", "Users", full, {}, { ip: "203.0.113.40" })).status).toBe(200);
    expect((await scim("GET", "Users", full, {}, { ip: "192.0.2.1" })).status).toBe(403);
  });
});

describe("SCIM Users (/api/scim/v2)", () => {
  it("creates a person in a verified domain as Member, finds them, and refuses others and repeats", async () => {
    const { token } = await ready();
    expect((await scim("POST", "Users", token, newUser("avery@elsewhere.example"))).status).toBe(400); // not a verified domain
    const made = await scim("POST", "Users", token, newUser("Avery@acme-sso.example", { externalId: "00u1" }));
    expect(made.status).toBe(201);
    const u = body<{ id: string; userName: string; active: boolean; meta: { location: string } }>(made);
    expect(u).toMatchObject({ userName: "avery@acme-sso.example", active: true }); expect(u.meta.location).toBe(`${ORIGIN}/api/scim/v2/Users/${u.id}`);
    expect((await memberOf(u.id))?.role).toBe("employee");
    expect((await store.profileById(u.id))?.status).toBe("Active");
    expect((await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).status).toBe(409);
    const found = body<{ totalResults: number; Resources: { id: string }[] }>(await scim("GET", 'Users?filter=userName eq "avery@acme-sso.example"', token));
    expect(found.totalResults).toBe(1); expect(found.Resources[0].id).toBe(u.id);
    expect(body<{ totalResults: number }>(await scim("GET", 'Users?filter=externalId eq "00u1"', token)).totalResults).toBe(1);
    expect((await scim("GET", 'Users?filter=title eq "x"', token)).status).toBe(400);
    expect(body<{ id: string }>(await scim("GET", `Users/${u.id}`, token)).id).toBe(u.id);
    expect(log("scim.user.created")[0].actor).toBe("SCIM (token Identity provider)");
  });
  it("links an existing member without changing their role, and replaces the password of an account never approved", async () => {
    const { casey, token } = await ready();
    const linked = body<{ id: string }>(await scim("POST", "Users", token, newUser("casey@acme-sso.example")));
    expect(linked.id).toBe(casey.id); expect((await memberOf(casey.id))?.role).toBe("admin");
    // someone else chose a password for this address when asking to join: it no longer works
    const id = await auth.createUser("blake@acme-sso.example", PW, "Blake Ray"); await store.insertProfile({ id, email: "blake@acme-sso.example", person: "Blake Ray", status: "Pending", requestedAt: clock });
    expect((await scim("POST", "Users", token, newUser("blake@acme-sso.example"))).status).toBe(201);
    expect(await auth.signInWithPassword("blake@acme-sso.example", PW)).toBeNull();
    expect((await store.profileById(id))?.status).toBe("Active");
  });
  it("BP-028: never ends a suspension: creating or reactivating the person is refused; a deactivation still offboards them", async () => {
    const { jordan, token } = await ready(); const SUSPENDED = "This person's membership is suspended in Selvara. A company admin resumes them there first.";
    const u = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example")));
    const riley = await member("riley@acme-sso.example", "employee", "Riley Fox");
    for (const id of [u.id, riley.id]) expect((await call("POST", `ws/members/${id}/suspend`, { reason: "Unusual sign-ins are being checked" }, jordan.cookie)).status).toBe(200);
    const again = await scim("POST", "Users", token, newUser("riley@acme-sso.example")); expect([again.status, detail(again)]).toEqual([409, SUSPENDED]);
    expect((await scim("PATCH", `Users/${u.id}`, token, deactivateOkta)).status).toBe(200); expect(await memberOf(u.id)).toMatchObject({ status: "Removed" });
    // held or removed before the suspension, then sent as active again
    dir.memberships.find((m) => m.userId === u.id)!.status = "Suspended";
    const on = await scim("PATCH", `Users/${u.id}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "Replace", path: "active", value: "True" }] });
    expect([on.status, detail(on)]).toEqual([409, SUSPENDED]); expect(await memberOf(u.id)).toMatchObject({ status: "Suspended" });
  });
  it("BP-028: a suspended person removed by the identity provider stays out, reactivated, created again or asking to join, until a company admin invites them", async () => {
    const { jordan, token } = await ready(); const LEFT = "This person was suspended when they left the company in Selvara. A company admin invites them again there first.";
    const activate = { schemas: [SCIM_PATCH], Operations: [{ op: "Replace", path: "active", value: "True" }] };
    const avery = await member("avery@acme-sso.example", "employee", "Avery Stone");
    const u = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))); expect(u.id).toBe(avery.id);
    expect((await call("POST", `ws/members/${u.id}/suspend`, { reason: "Unusual sign-ins are being checked" }, jordan.cookie)).status).toBe(200);
    expect((await scim("PATCH", `Users/${u.id}`, token, deactivateOkta)).status).toBe(200); expect(await memberOf(u.id)).toMatchObject({ status: "Removed" });
    const on = await scim("PATCH", `Users/${u.id}`, token, activate); expect([on.status, detail(on)]).toEqual([409, LEFT]); expect(await memberOf(u.id)).toMatchObject({ status: "Removed" });
    // a request to join is not an admin's answer
    expect(await dir.requestToJoin(ACME, u.id, clock, audited({ id: u.id, name: "Avery Stone", role: "", tenantId: ACME, ip: "" }, "team.join.requested", "Avery Stone", clock))).toBe(true);
    expect(detail(await scim("PATCH", `Users/${u.id}`, token, activate))).toBe(LEFT); expect(await memberOf(u.id)).toMatchObject({ status: "Pending" });
    // removed from the directory and created again
    expect((await scim("DELETE", `Users/${u.id}`, token, {}, { type: null })).status).toBe(204);
    const again = await scim("POST", "Users", token, newUser("avery@acme-sso.example")); expect([again.status, detail(again)]).toEqual([409, LEFT]);
    // a company admin invites them: they are a member again
    const inv = await call("POST", "team/invitations", { email: "avery@acme-sso.example", role: "employee" }, jordan.cookie); expect(inv.status).toBe(200);
    const id = body<{ id: string }>(inv).id;
    expect(await dir.acceptInvitation(ACME, u.id, id, clock, audited({ id: u.id, name: "Avery Stone", role: "", tenantId: ACME, ip: "" }, "member.joined", "Avery Stone", clock))).toBe(true);
    expect(await memberOf(u.id)).toMatchObject({ status: "Active" });
  });
  it("BP-028: once invited again, the identity provider deactivates and reactivates them as anyone else", async () => {
    const { jordan, token } = await ready(); const activate = { schemas: [SCIM_PATCH], Operations: [{ op: "Replace", path: "active", value: "True" }] };
    const u = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example")));
    await call("POST", `ws/members/${u.id}/suspend`, { reason: "Unusual sign-ins are being checked" }, jordan.cookie); await scim("PATCH", `Users/${u.id}`, token, deactivateOkta);
    expect((await scim("PATCH", `Users/${u.id}`, token, activate)).status).toBe(409);
    const id = body<{ id: string }>(await call("POST", "team/invitations", { email: "avery@acme-sso.example", role: "employee" }, jordan.cookie)).id;
    await dir.acceptInvitation(ACME, u.id, id, clock, audited({ id: u.id, name: "Avery Stone", role: "", tenantId: ACME, ip: "" }, "member.joined", "Avery Stone", clock));
    for (const [change, status] of [[activate, "Active"], [deactivateOkta, "Removed"], [activate, "Active"]] as const) { expect((await scim("PATCH", `Users/${u.id}`, token, change)).status).toBe(200); expect(await memberOf(u.id)).toMatchObject({ status }); }
    // suspended a second time, the same rule holds again
    await call("POST", `ws/members/${u.id}/suspend`, { reason: "Unusual sign-ins are being checked" }, jordan.cookie); await scim("PATCH", `Users/${u.id}`, token, deactivateOkta);
    expect((await scim("PATCH", `Users/${u.id}`, token, activate)).status).toBe(409);
  });
  it("finds a person beyond the first 500 members: deactivated, refused as one of the last two admins, held, and the held change applied", async () => {
    const { jordan, casey, token } = await ready();
    const u = body<{ id: string }>(await scim("POST", "Users", token, newUser("zoe@acme-sso.example"))); const c = body<{ id: string }>(await scim("POST", "Users", token, newUser("casey@acme-sso.example")));
    const all = dir.members.bind(dir); dir.members = async (...a: Parameters<typeof all>) => (await all(...a)).filter((m) => m.userId !== u.id && m.userId !== casey.id); // as when both sort after the 500th
    expect((await scim("PATCH", `Users/${u.id}`, token, deactivateOkta)).status).toBe(200); expect(dir.memberships.find((m) => m.userId === u.id)!.status).toBe("Removed");
    expect(detail(await scim("PATCH", `Users/${c.id}`, token, deactivateOkta))).toMatch(/last two admins/);
    const riley = await member("riley@acme-sso.example", "admin", "Riley Park");
    expect(detail(await scim("PATCH", `Users/${c.id}`, token, deactivateOkta))).toMatch(/Held/); const h = (await data(jordan.cookie)).held[0];
    expect((await call("POST", `ws/scim-held/${h.id}/apply`, {}, riley.cookie)).status).toBe(200); expect(dir.memberships.find((m) => m.userId === casey.id)!.status).toBe("Removed");
  });
  it("deactivates (Okta) as offboarding, reactivates (Entra) as Member, and deletes", async () => {
    const { jordan, token } = await ready();
    const u = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example")));
    const off = await scim("PATCH", `Users/${u.id}`, token, deactivateOkta);
    expect(off.status).toBe(200); expect(body<{ active: boolean }>(off).active).toBe(false);
    expect(await memberOf(u.id)).toMatchObject({ status: "Removed" });
    expect(log("person.offboarded")[0].target).toContain("Jordan Lee"); // items to the Company Owner
    const on = await scim("PATCH", `Users/${u.id}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "Replace", path: "active", value: "True" }] });
    expect(body<{ active: boolean }>(on).active).toBe(true); expect(await memberOf(u.id)).toMatchObject({ status: "Active", role: "employee" });
    expect((await scim("PATCH", `Users/${u.id}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "replace", path: "userName", value: "x@acme-sso.example" }] })).status).toBe(400);
    expect((await scim("DELETE", `Users/${u.id}`, token, {}, { type: null })).status).toBe(204);
    expect((await scim("GET", `Users/${u.id}`, token)).status).toBe(404);
    expect(await memberOf(u.id)).toMatchObject({ status: "Removed" });
    expect(jordan.id).toBeTruthy();
  });
  it("creates a deleted person again, and can still manage and delete them", async () => {
    const { jordan, casey, token } = await ready(); const find = async (q: string) => body<{ totalResults: number }>(await scim("GET", `Users${q}`, token)).totalResults;
    const u = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example", { externalId: "00u1" })));
    const g = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Risk team", [u.id]))).id; await mapGroup(jordan.cookie, casey.cookie, g, "analyst"); expect(await roleOf(u.id)).toBe("analyst");
    const linked = async () => body<{ linked: number }>(await call("GET", "ws/data/scim", {}, jordan.cookie)).linked;
    for (let round = 0; round < 2; round++) { // more than once: every deletion can be followed by a new start
      expect((await scim("DELETE", `Users/${u.id}`, token, {}, { type: null })).status).toBe(204);
      // for the identity provider the person is gone, by every read and every write
      expect([await find(""), await find('?filter=userName eq "avery@acme-sso.example"'), await find('?filter=externalId eq "00u1"'), await linked()]).toEqual([0, 0, 0, 0]);
      for (const [m, b] of [["GET", {}], ["DELETE", {}], ["PATCH", deactivateOkta], ["PUT", newUser("avery@acme-sso.example")]] as const) expect((await scim(m, `Users/${u.id}`, token, b)).status).toBe(404);
      expect(body<{ members: unknown[] }>(await scim("PATCH", `Groups/${g}`, token, addMembers([u.id]))).members).toEqual([]); // not a provisioned user now
      // the record that stays names nobody
      const kept = await d.ws.tx({ id: "", name: "test", role: "system", tenantId: ACME, ip: "" }, clock, async (t) => JSON.stringify((await t.get("scim-user", u.id))!.data)); expect(kept).not.toMatch(/avery|stone|00u1/i);
      const again = await scim("POST", "Users", token, newUser("avery@acme-sso.example", { externalId: "00u1" }));
      expect(again.status).toBe(201); expect(body<{ id: string; active: boolean }>(again)).toMatchObject({ id: u.id, active: true });
      expect(await memberOf(u.id)).toMatchObject({ status: "Active", role: "employee" }); // the group's role does not come back by itself
      expect([await find(""), await linked()]).toEqual([1, 1]);
      expect((await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).status).toBe(409); // once
    }
    expect((await scim("PATCH", `Users/${u.id}`, token, deactivateOkta)).status).toBe(200); expect(await memberOf(u.id)).toMatchObject({ status: "Removed" });
  });
  it("closes what was held or asked before a deletion, so it is not applied to the person created again", async () => {
    const { jordan, casey, token } = await ready(); const post = async (n: string) => body<{ id: string }>(await scim("POST", "Users", token, newUser(`${n}@acme-sso.example`))).id;
    const u = await post("avery"); const adm = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Admins", []))).id; await mapGroup(jordan.cookie, casey.cookie, adm, "admin");
    const heldOf = async () => (await data(jordan.cookie)).held.filter((x) => x.userId === u);
    const asked = () => dir.pendingApproval(ACME, "", "team-role", u, clock);
    // a grant a group asked for, sent on by an admin as a team request
    await scim("PATCH", `Groups/${adm}`, token, addMembers([u])); expect(await heldOf()).toHaveLength(1);
    expect((await call("POST", `ws/scim-held/${(await heldOf())[0].id}/apply`, {}, jordan.cookie)).status).toBe(202); expect(await asked()).toBe(true);
    // and a deletion held for a burst, which goes through later
    await setting("scim.bulkHold", 5); const others: string[] = []; for (let i = 0; i < 5; i++) others.push(await post(`person${i}`));
    for (const id of others) await scim("DELETE", `Users/${id}`, token, {}, { type: null });
    expect((await scim("DELETE", `Users/${u}`, token, {}, { type: null })).status).toBe(409); expect(await heldOf()).toHaveLength(1); const old = (await heldOf())[0].id;
    clock += 11 * 60_000; expect((await scim("DELETE", `Users/${u}`, token, {}, { type: null })).status).toBe(204);
    expect(await heldOf()).toEqual([]); expect(await asked()).toBe(false);
    expect(log("scim.held.superseded")[0].target).toContain("the user was deleted"); expect(log("approval.team-role.withdrawn")[0].target).toContain("the identity provider deleted the person");
    expect(await post("avery")).toBe(u); expect((await call("POST", `ws/scim-held/${old}/apply`, {}, jordan.cookie)).status).toBe(404);
    expect(await memberOf(u)).toMatchObject({ status: "Active", role: "employee" });
  });
  it("holds a removal, and tells the admins, also while a held role waits for the same person", async () => {
    const { jordan, casey, token } = await ready(); const u = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const own = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Owners", []))).id; await mapGroup(jordan.cookie, casey.cookie, own, "owner");
    const adm = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Admins", []))).id; await mapGroup(jordan.cookie, casey.cookie, adm, "admin");
    for (const g of [own, adm]) await scim("PATCH", `Groups/${g}`, token, addMembers([u])); expect(await roleOf(u)).toBe("owner");
    const held = async () => (await data(jordan.cookie)).held.filter((x) => x.userId === u).map((x) => (x as unknown as { action: string }).action).sort(); expect(await held()).toEqual(["grant"]);
    const first = await scim("PATCH", `Users/${u}`, token, deactivateOkta); expect([first.status, detail(first).slice(0, 5)]).toEqual([409, "Held:"]);
    expect(await held()).toEqual(["deactivate", "grant"]); expect(log("scim.user.held")).toHaveLength(1);
    expect(store.notices.filter((n) => n.userId === casey.id && n.text.includes("asked to deactivate Avery Stone"))).toHaveLength(1);
    await scim("PATCH", `Users/${u}`, token, deactivateOkta); expect(await held()).toEqual(["deactivate", "grant"]); // sent again: once
  });
  it("keeps the account's name up to date after the person was created again", async () => {
    const { token } = await ready(); const u = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    await scim("DELETE", `Users/${u}`, token, {}, { type: null }); await scim("POST", "Users", token, newUser("avery@acme-sso.example"));
    await scim("PUT", `Users/${u}`, token, newUser("avery@acme-sso.example", { name: { givenName: "Avery", familyName: "Reed" } })); expect((await store.profileById(u))!.person).toBe("Avery Reed");
  });
  it("never answers inactive while the person is a member: active false ends the access whatever the link says", async () => {
    const { jordan, token } = await ready();
    const riley = await member("riley@acme-sso.example", "analyst", "Riley Park");
    const made = await scim("POST", "Users", token, newUser("riley@acme-sso.example", { active: false })); expect(made.status).toBe(201);
    expect(body<{ active: boolean }>(made).active).toBe(true); expect(await memberOf(riley.id)).toMatchObject({ status: "Active", role: "analyst" });
    expect(body<{ active: boolean }>(await scim("PATCH", `Users/${riley.id}`, token, deactivateOkta)).active).toBe(false); expect(await memberOf(riley.id)).toMatchObject({ status: "Removed" });
    // an admin let them back in; the identity provider says inactive again
    const inv = body<{ id: string }>(await call("POST", "team/invitations", { email: "riley@acme-sso.example", role: "employee" }, jordan.cookie)).id;
    expect(await dir.acceptInvitation(ACME, riley.id, inv, clock, audited({ id: riley.id, name: "Riley Park", role: "", tenantId: ACME, ip: "" }, "member.joined", "Riley Park", clock))).toBe(true); expect(await memberOf(riley.id)).toMatchObject({ status: "Active" });
    // a change that does not say inactive ends nothing: a name, and an attribute Selvara does not keep
    const before = log("scim.user.deactivated").length;
    for (const op of [{ op: "Replace", path: "displayName", value: "Riley J. Park" }, { op: "Add", path: "title", value: "Analyst" }]) expect((await scim("PATCH", `Users/${riley.id}`, token, { schemas: [SCIM_PATCH], Operations: [op] })).status).toBe(200);
    expect(await memberOf(riley.id)).toMatchObject({ status: "Active" }); expect(log("scim.user.deactivated")).toHaveLength(before); expect(body<{ displayName: string }>(await scim("GET", `Users/${riley.id}`, token)).displayName).toBe("Riley J. Park");
    // "inactive" said outright does, by PATCH as by PUT
    expect((await scim("PUT", `Users/${riley.id}`, token, newUser("riley@acme-sso.example", { active: false }))).status).toBe(200); expect(await memberOf(riley.id)).toMatchObject({ status: "Removed" });
    const none = log("scim.user.deactivated").length; await scim("PATCH", `Users/${riley.id}`, token, deactivateOkta); expect(log("scim.user.deactivated")).toHaveLength(none); // nothing left to end
  });
  it("refuses one of the last two admins, holds a privileged person for another admin, and holds a burst", async () => {
    const { jordan, casey, token } = await ready();
    const c = body<{ id: string }>(await scim("POST", "Users", token, newUser("casey@acme-sso.example")));
    expect(detail(await scim("PATCH", `Users/${c.id}`, token, deactivateOkta))).toMatch(/last two admins/);
    const riley = await member("riley@acme-sso.example", "admin", "Riley Park");
    const held = await scim("PATCH", `Users/${c.id}`, token, deactivateOkta);
    expect(held.status).toBe(409); expect(detail(held)).toMatch(/Held/);
    await scim("PATCH", `Users/${c.id}`, token, deactivateOkta); // sent again: still one held change
    const h = (await data(jordan.cookie)).held; expect(h).toHaveLength(1);
    expect((await call("POST", `ws/scim-held/${h[0].id}/apply`, {}, casey.cookie)).status).toBe(403); // not about yourself
    // BP-029: applying a held removal needs a fresh confirmation (a session without a valid one is refused, and nobody is removed)
    const unconfirmed = await call("POST", `ws/scim-held/${h[0].id}/apply`, { stepUp: "not-a-confirmation" }, riley.cookie);
    expect(unconfirmed.status).toBe(403); expect(body<{ code: string }>(unconfirmed).code).toBe("STEP_UP_REQUIRED");
    expect(await memberOf(casey.id)).toMatchObject({ status: "Active" }); expect((await data(jordan.cookie)).held).toHaveLength(1);
    expect((await call("POST", `ws/scim-held/${h[0].id}/apply`, {}, riley.cookie)).status).toBe(200);
    expect(await memberOf(casey.id)).toMatchObject({ status: "Removed" });
    // a burst: more than scim.bulkHold deactivations in ten minutes are held
    await setting("scim.bulkHold", 5);
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(body<{ id: string }>(await scim("POST", "Users", token, newUser(`person${i}@acme-sso.example`))).id);
    const codes: number[] = []; for (const id of ids) codes.push((await scim("PATCH", `Users/${id}`, token, deactivateOkta)).status);
    expect(codes.filter((x) => x === 200).length).toBe(3); // the window already counted the two changes about Casey
    expect((await data(jordan.cookie)).held.filter((x) => x.why === "bulk")).toHaveLength(4);
    expect(log("scim.user.held").length).toBe(5);
  });
  it("accepts SCIM's content type and refuses others; the service configuration needs the token", async () => {
    const { token } = await ready();
    expect((await scim("POST", "Users", token, newUser("avery@acme-sso.example"), { type: "text/plain" })).status).toBe(415);
    expect((await scim("POST", "Users", token, newUser("avery@acme-sso.example"), { type: "application/json" })).status).toBe(201);
    expect((await scim("GET", "ServiceProviderConfig", "nope")).status).toBe(401);
    expect(body<{ patch: { supported: boolean } }>(await scim("GET", "ServiceProviderConfig", token)).patch.supported).toBe(true);
  });
});

/* ---------------- SSO phase S5: Groups and role mapping ---------------- */
const roleOf = async (id: string) => (await memberOf(id))?.role;
const groupBody = (displayName: string, members: string[] = []) => ({ schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"], displayName, members: members.map((value) => ({ value })) });
const addMembers = (ids: string[]) => ({ schemas: [SCIM_PATCH], Operations: [{ op: "Add", path: "members", value: ids.map((value) => ({ value })) }] });
/** Maps a group (Jordan asks, Casey approves). */
async function mapGroup(jordan: string, casey: string, groupId: string, role: string) {
  expect((await call("POST", `ws/scim-groups/${groupId}/mapping`, { role }, jordan)).status).toBe(200);
  const ap = body<{ groups: { id: string; approvalId?: string }[] }>(await call("GET", "ws/data/scim-groups", {}, jordan)).groups.find((g) => g.id === groupId)!.approvalId!;
  expect((await call("POST", `ws/four-eyes/${ap}/approve`, { reason: "Approved: matches the access policy" }, casey)).status).toBe(200);
}

describe("the group rules (lib/scim.ts)", () => {
  it("gives the highest direct role, asks for a reviewed one, and maps no outside role", () => {
    expect(rolesFromGroups([])).toEqual({ direct: "employee", reviewed: null });
    expect(rolesFromGroups(["analyst", "owner", "employee"])).toEqual({ direct: "owner", reviewed: null });
    expect(rolesFromGroups(["billing", "analyst", "admin"])).toEqual({ direct: "analyst", reviewed: "admin" });
    expect(mappingBlock("owner")).toBeNull(); expect(mappingBlock("")).toBeNull();
    for (const r of ["auditor", "vendor", "viewer", "super"]) expect(mappingBlock(r)).toMatch(/maps to/);
  });
  it("applies Okta's and Microsoft Entra's group PATCH forms", () => {
    const g = { displayName: "Finance", externalId: null, members: ["a", "b"] };
    expect(applyGroupPatch(g, addMembers(["c", "a"]))).toEqual({ ...g, members: ["a", "b", "c"] });
    expect(applyGroupPatch(g, { schemas: [SCIM_PATCH], Operations: [{ op: "Remove", path: "members", value: [{ value: "a" }] }] })).toEqual({ ...g, members: ["b"] });
    expect(applyGroupPatch(g, { schemas: [SCIM_PATCH], Operations: [{ op: "remove", path: 'members[value eq "b"]' }] })).toEqual({ ...g, members: ["a"] });
    expect(applyGroupPatch(g, { schemas: [SCIM_PATCH], Operations: [{ op: "replace", value: { id: "x", displayName: "Finance EU" } }] })).toEqual({ ...g, displayName: "Finance EU" });
    expect(applyGroupPatch(g, { schemas: [SCIM_PATCH], Operations: [{ op: "Replace", path: "displayName", value: "" }] })).toMatch(/empty/);
    expect(parseGroupFilter('displayName eq "Finance"')).toEqual({ attr: "displayName", value: "Finance" });
    expect(parseGroupFilter('members eq "a"')).toBe("invalid");
  });
});

describe("duties in a mapping (lib/scim.ts; owner decision 2026-12-19)", () => {
  it("checks a mapping's duties, and plans what groups add, ask for and take away", () => {
    expect(mappingDutiesBlock("analyst", ["privacy_officer", "risk_committee"], "standard")).toBeNull();
    expect(mappingDutiesBlock("", ["workspace_admin"], "standard")).toMatch(/Workspace Admin/);
    expect(mappingDutiesBlock("", ["privacy_officer", "privacy_officer"], "standard")).toMatch(/twice/);
    expect(mappingDutiesBlock("", ["privacy_officer", "risk_owner", "policy_owner", "control_owner", "access_approver", "risk_manager"], "standard")).toMatch(/at most 5/);
    expect(mappingDutiesBlock("owner", ["control_tester"], "standard")).toBeNull();
    expect(mappingDutiesBlock("owner", ["control_tester"], "regulated")).toMatch(/cannot be held by one person/); // Process Owner holds Control Owner
    expect(mappingDutiesBlock("", ["risk_manager", "risk_committee"], "regulated")).toMatch(/cannot be held by one person/);
    expect(dutyPlan(["privacy_officer"], [], [])).toEqual({ add: [], ask: ["privacy_officer"], remove: [] }); // it decides personal data breaches: a second admin
    expect(dutyPlan(["privacy_officer"], ["privacy_officer"], ["privacy_officer"])).toEqual({ add: [], ask: [], remove: [] }); // whoever holds it keeps it
    // groups gave privacy_officer before; an admin gave policy_owner; groups now give risk_committee and access_approver
    expect(dutyPlan(["risk_committee", "access_approver"], ["privacy_officer", "policy_owner"], ["privacy_officer"]))
      .toEqual({ add: ["access_approver"], ask: ["risk_committee"], remove: ["privacy_officer"] });
    expect(dutyPlan([], ["policy_owner"], [])).toEqual({ add: [], ask: [], remove: [] }); // a duty an admin gave stays
  });
});

describe("SCIM Groups and role mapping (/api/scim/v2/Groups)", () => {
  it("stores groups as names until mapped; a second admin approves a mapping, which sets the members' roles", async () => {
    const { jordan, casey, token } = await ready();
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const b = body<{ id: string }>(await scim("POST", "Users", token, newUser("blake@acme-sso.example"))).id;
    const made = await scim("POST", "Groups", token, groupBody("Risk team", [a, "00000000-0000-4000-8000-00000000dead"]));
    expect(made.status).toBe(201);
    const g = body<{ id: string; members: { value: string; display: string }[] }>(made);
    expect(g.members).toEqual([{ value: a, display: "Avery Stone", $ref: `${ORIGIN}/api/scim/v2/Users/${a}` }]); // not provisioned: ignored
    expect((await scim("POST", "Groups", token, groupBody("risk TEAM"))).status).toBe(409);
    expect(await roleOf(a)).toBe("employee"); // a name only
    expect(error(await call("POST", `ws/scim-groups/${g.id}/mapping`, { role: "auditor" }, jordan.cookie))).toMatch(/maps to/);
    expect(error(await call("POST", `ws/scim-groups/${g.id}/mapping`, { role: "analyst" }, casey.cookie))).toMatch(/Company Owner/); // not the owner, not delegated
    await mapGroup(jordan.cookie, casey.cookie, g.id, "analyst");
    expect(await roleOf(a)).toBe("analyst");
    // joining the group gives the role; leaving every mapped group returns the person to Member
    expect((await scim("PATCH", `Groups/${g.id}`, token, addMembers([b]))).status).toBe(200);
    expect(await roleOf(b)).toBe("analyst");
    await scim("PATCH", `Groups/${g.id}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "remove", path: `members[value eq "${a}"]` }] });
    expect(await roleOf(a)).toBe("employee");
    // the highest of several mapped groups
    const owners = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Process owners", [b]))).id;
    await mapGroup(jordan.cookie, casey.cookie, owners, "owner");
    expect(await roleOf(b)).toBe("owner");
    // deleting a mapped group removes its mapping and recomputes
    expect((await scim("DELETE", `Groups/${owners}`, token, {}, { type: null })).status).toBe(204);
    expect(await roleOf(b)).toBe("analyst");
    expect(log("scim.mapping.changed")).toHaveLength(2); expect(log("scim.group.deleted")[0].target).toContain("mapping to Process Owner removed");
    const list = body<{ totalResults: number; Resources: { displayName: string; members?: unknown }[] }>(await scim("GET", "Groups?excludedAttributes=members", token));
    expect(list.totalResults).toBe(1); expect(list.Resources[0].members).toBeUndefined();
  });
  it("never changes an admin by groups, and holds Company Admin for a person who files a team request", async () => {
    const { jordan, casey, token } = await ready();
    const riley = await member("riley@acme-sso.example", "admin", "Riley Park");
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    await scim("POST", "Users", token, newUser("casey@acme-sso.example")); // Casey (admin) is linked too
    const g = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Admins", [a, casey.id]))).id;
    await mapGroup(jordan.cookie, casey.cookie, g, "admin");
    expect(await roleOf(a)).toBe("employee"); // never given by a group
    expect(await roleOf(casey.id)).toBe("admin");
    const held = body<{ held: { id: string; action: string; userId: string }[] }>(await call("GET", "ws/data/scim", {}, jordan.cookie)).held.filter((x) => x.action === "grant");
    expect(held.map((x) => x.userId)).toEqual([a]);
    const ask = await call("POST", `ws/scim-held/${held[0].id}/apply`, {}, riley.cookie);
    expect(ask.status).toBe(202);
    const req = body<{ id: string; title: string; status: string }[]>(await call("GET", "team/approvals", {}, jordan.cookie)).find((x) => x.title === "Grant Company Admin to Avery Stone")!;
    expect(req.status).toBe("Pending");
    expect((await call("POST", `team/approvals/${req.id}/approve`, { reason: "Approved: joins the admin group" }, riley.cookie)).status).toBe(403); // the requester never approves
    // a group of admins does not take admin away
    await scim("PATCH", `Groups/${g}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "remove", path: "members" }] });
    expect(await roleOf(casey.id)).toBe("admin");
  });
  it("holds role changes over the burst limit, which an admin applies", async () => {
    const { jordan, casey, token } = await ready();
    await setting("scim.bulkHold", 5);
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(body<{ id: string }>(await scim("POST", "Users", token, newUser(`person${i}@acme-sso.example`))).id);
    const g = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Analysts"))).id;
    await mapGroup(jordan.cookie, casey.cookie, g, "analyst"); // no members yet: nothing changes, nothing counted
    await scim("PATCH", `Groups/${g}`, token, addMembers(ids));
    const roles = await Promise.all(ids.map(roleOf));
    expect(roles.filter((r) => r === "analyst")).toHaveLength(5);
    const held = body<{ held: { id: string; action: string; why: string }[] }>(await call("GET", "ws/data/scim", {}, jordan.cookie)).held.filter((x) => x.action === "role");
    expect(held).toHaveLength(2); expect(held[0].why).toBe("bulk");
    expect((await call("POST", `ws/scim-held/${held[0].id}/apply`, {}, casey.cookie)).status).toBe(200);
    expect((await Promise.all(ids.map(roleOf))).filter((r) => r === "analyst")).toHaveLength(6);
  });
  it("sets roles only for people in a mapped group; a role an admin set for anyone else stays (decision of 2026-12-19)", async () => {
    const { jordan, casey, token } = await ready();
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const byHand = (from: string, to: string) => dir.setRole(ACME, jordan.id, a, from, to, clock, audited({ id: jordan.id, name: "Jordan Lee", role: "admin", tenantId: ACME, ip: "198.51.100.7" }, "member.role.changed", `Avery: ${from} → ${to}`, clock));
    await byHand("employee", "owner");
    // an unmapped group, and a group mapped only to a reviewed role, leave the role an admin set
    const plain = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("All staff", [a]))).id;
    const admins = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Admins"))).id;
    await mapGroup(jordan.cookie, casey.cookie, admins, "admin");
    await scim("PATCH", `Groups/${admins}`, token, addMembers([a]));
    expect(await roleOf(a)).toBe("owner");
    // joining a group mapped to a direct role: the group decides
    const analysts = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Analysts"))).id;
    await mapGroup(jordan.cookie, casey.cookie, analysts, "analyst");
    await scim("PATCH", `Groups/${analysts}`, token, addMembers([a]));
    expect(await roleOf(a)).toBe("analyst");
    // leaving it: back to Member, once; afterwards a role an admin sets stays through later group changes
    await scim("PATCH", `Groups/${analysts}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "remove", path: `members[value eq "${a}"]` }] });
    expect(await roleOf(a)).toBe("employee");
    await byHand("employee", "owner");
    await scim("PATCH", `Groups/${plain}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "replace", value: { displayName: "Everyone" } }] });
    await scim("PATCH", `Groups/${admins}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "remove", path: "members" }] });
    expect(await roleOf(a)).toBe("owner");
  });
  it("gives a reactivated person their mapped groups' role back", async () => {
    const { jordan, casey, token } = await ready();
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const g = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Analysts", [a]))).id;
    await mapGroup(jordan.cookie, casey.cookie, g, "analyst");
    expect(await roleOf(a)).toBe("analyst");
    expect((await scim("PATCH", `Users/${a}`, token, deactivateOkta)).status).toBe(200);
    expect((await memberOf(a))?.status).not.toBe("Active");
    expect((await scim("PATCH", `Users/${a}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "Replace", path: "active", value: "True" }] })).status).toBe(200);
    expect(await roleOf(a)).toBe("analyst");
  });
  it("BP-028: a group left during a suspension takes its role away when the person is resumed, directly or through a second admin", async () => {
    const { jordan, casey, token } = await ready(); const why = { reason: "Unusual sign-ins are being checked" };
    for (const role of ["analyst", "owner"]) {
      const a = body<{ id: string }>(await scim("POST", "Users", token, newUser(`${role}.stone@acme-sso.example`))).id;
      const g = body<{ id: string }>(await scim("POST", "Groups", token, groupBody(`Group ${role}`, [a]))).id;
      await mapGroup(jordan.cookie, casey.cookie, g, role); expect(await roleOf(a)).toBe(role);
      expect((await call("POST", `ws/members/${a}/suspend`, why, jordan.cookie)).status).toBe(200);
      await scim("PATCH", `Groups/${g}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "remove", path: "members" }] });
      expect(await memberOf(a)).toMatchObject({ role, status: "Suspended" });
      const r = await call("POST", `ws/members/${a}/resume`, why, jordan.cookie);
      if (role === "owner") { expect(r.status).toBe(202); expect((await call("POST", `team/approvals/${body<{ id: string }>(r).id}/approve`, why, casey.cookie)).status).toBeLessThan(300); }
      expect(await memberOf(a)).toMatchObject({ role: "employee", status: "Active" });
    }
  });
  it("gives a mapping's duties: one that decides nothing at once, a deciding one through a held change and a second admin", async () => {
    const { jordan, casey, token } = await ready();
    const riley = await member("riley@acme-sso.example", "admin", "Riley Park");
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    // an admin gave Avery Policy Owner by hand: groups never take it away
    await dir.setDuties(ACME, jordan.id, a, [], ["policy_owner"], clock, audited({ id: jordan.id, name: "Jordan Lee", role: "admin", tenantId: ACME, ip: "198.51.100.7" }, "member.duty.granted", "Avery: Policy Owner", clock));
    const g = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Risk committee", [a]))).id;
    expect(error(await call("POST", `ws/scim-groups/${g}/mapping`, { role: "", duties: ["workspace_admin"] }, jordan.cookie))).toMatch(/Workspace Admin/);
    expect((await call("POST", `ws/scim-groups/${g}/mapping`, { role: "", duties: ["control_tester", "risk_committee"] }, jordan.cookie)).status).toBe(200);
    const ap = body<{ groups: { id: string; approvalId?: string; pendingDuties?: string[] }[] }>(await call("GET", "ws/data/scim-groups", {}, jordan.cookie)).groups.find((x) => x.id === g)!;
    expect(ap.pendingDuties).toEqual(["control_tester", "risk_committee"]);
    expect((await call("POST", `ws/four-eyes/${ap.approvalId}/approve`, { reason: "Approved: committee members per the charter" }, casey.cookie)).status).toBe(200);
    expect(await roleOf(a)).toBe("employee"); // duties only: the role is not the group's
    expect((await memberOf(a))?.duties).toEqual(["policy_owner", "control_tester"]);
    const told = () => store.notices.filter((n) => n.userId === a && /duty/.test(n.text)).map((n) => n.text); // the member, once for each change, without a name
    expect(told()).toEqual([expect.stringMatching(/^You were given the Control Tester duty in /)]);
    // Risk Committee member decides risks: held for an admin, who asks a second admin
    const held = body<{ held: { id: string; action: string; to?: string }[] }>(await call("GET", "ws/data/scim", {}, jordan.cookie)).held.filter((x) => x.action === "duty");
    expect(held.map((x) => x.to)).toEqual(["risk_committee"]); expect(log("scim.duty.held")).toHaveLength(1);
    expect((await call("POST", `ws/scim-held/${held[0].id}/apply`, {}, riley.cookie)).status).toBe(202);
    const req = body<{ id: string; title: string }[]>(await call("GET", "team/approvals", {}, jordan.cookie)).find((x) => x.title === "Give Risk Committee member to Avery Stone")!;
    expect((await call("POST", `team/approvals/${req.id}/approve`, { reason: "Approved: joins the risk committee" }, riley.cookie)).status).toBe(403); // the requester never approves
    expect((await call("POST", `team/approvals/${req.id}/approve`, { reason: "Approved: joins the risk committee" }, jordan.cookie)).status).toBe(200);
    expect((await memberOf(a))?.duties).toEqual(["policy_owner", "control_tester", "risk_committee"]);
    expect(told()).toHaveLength(2); expect(told()[1]).toMatch(/^You were given the Risk Committee member duty in /);
    expect(store.notices.filter((n) => n.userId === casey.id && /Riley Park asked to give Risk Committee member to Avery Stone/.test(n.text)).map((n) => n.link)).toEqual(["/ws/team/requests"]);
    // a later group change asks for nothing again
    await scim("PATCH", `Groups/${g}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "replace", value: { displayName: "Risk Committee" } }] });
    expect(log("scim.duty.held")).toHaveLength(1);
    // leaving the group takes away what groups gave, and only that
    await scim("PATCH", `Groups/${g}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "remove", path: `members[value eq "${a}"]` }] });
    expect((await memberOf(a))?.duties).toEqual(["policy_owner"]);
    expect(told().slice(2).sort()).toEqual([expect.stringMatching(/^The Control Tester duty was taken away from you in /), expect.stringMatching(/^The Risk Committee member duty was taken away from you in /)]);
  });
  it("the Privacy Officer duty, which decides personal data breaches, comes from a group only through a second admin; whoever holds it keeps it", async () => {
    const { jordan, casey, token } = await ready(); const riley = await member("riley@acme-sso.example", "admin", "Riley Park");
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const g = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Privacy", [a]))).id;
    expect((await call("POST", `ws/scim-groups/${g}/mapping`, { role: "", duties: ["privacy_officer"] }, jordan.cookie)).status).toBe(200);
    const ap = body<{ groups: { id: string; approvalId?: string }[] }>(await call("GET", "ws/data/scim-groups", {}, jordan.cookie)).groups.find((x) => x.id === g)!;
    expect((await call("POST", `ws/four-eyes/${ap.approvalId}/approve`, { reason: "Approved: the privacy team" }, casey.cookie)).status).toBe(200);
    expect((await memberOf(a))?.duties ?? []).toEqual([]); // the mapping alone gives nothing
    const held = body<{ held: { id: string; action: string; to?: string }[] }>(await call("GET", "ws/data/scim", {}, jordan.cookie)).held.filter((x) => x.action === "duty"); expect(held.map((x) => x.to)).toEqual(["privacy_officer"]);
    expect((await call("POST", `ws/scim-held/${held[0].id}/apply`, {}, riley.cookie)).status).toBe(202); expect((await memberOf(a))?.duties ?? []).toEqual([]);
    const req = body<{ id: string; title: string }[]>(await call("GET", "team/approvals", {}, jordan.cookie)).find((x) => x.title === "Give Privacy Officer to Avery Stone")!; const why = { reason: "Approved: our Privacy Officer" };
    expect((await call("POST", `team/approvals/${req.id}/approve`, why, riley.cookie)).status).toBe(403); expect((await call("POST", `team/approvals/${req.id}/approve`, why, jordan.cookie)).status).toBe(200);
    expect((await memberOf(a))?.duties).toEqual(["privacy_officer"]);
    await scim("PATCH", `Groups/${g}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "replace", value: { displayName: "Privacy team" } }] }); expect(log("scim.duty.held")).toHaveLength(1); expect((await memberOf(a))?.duties).toEqual(["privacy_officer"]);
  });
  it("never gives a toxic combination on the Regulated plan, and withdraws a held duty no group asks for", async () => {
    const { jordan, casey, token } = await ready();
    dir.govPlatform.set(ACME, { tier: "regulated", locks: {} });
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const owners = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Process owners", [a]))).id;
    await mapGroup(jordan.cookie, casey.cookie, owners, "owner");
    expect(await roleOf(a)).toBe("owner");
    expect(error(await call("POST", `ws/scim-groups/${owners}/mapping`, { role: "owner", duties: ["control_tester"] }, jordan.cookie))).toMatch(/cannot be held by one person/);
    // another group asks for Control Tester: Avery is a Process Owner (Control Owner), so it is refused for Avery and logged
    const testers = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Testers"))).id;
    expect((await call("POST", `ws/scim-groups/${testers}/mapping`, { role: "", duties: ["control_tester", "internal_auditor"] }, jordan.cookie)).status).toBe(200);
    const ap = body<{ groups: { id: string; approvalId?: string }[] }>(await call("GET", "ws/data/scim-groups", {}, jordan.cookie)).groups.find((x) => x.id === testers)!.approvalId!;
    expect((await call("POST", `ws/four-eyes/${ap}/approve`, { reason: "Approved: testing team per the plan" }, casey.cookie)).status).toBe(200);
    await scim("PATCH", `Groups/${testers}`, token, addMembers([a]));
    expect((await memberOf(a))?.duties ?? []).toEqual([]);
    expect(log("scim.duty.refused")[0].target).toMatch(/Control Tester for Avery Stone/);
    const held = () => call("GET", "ws/data/scim", {}, jordan.cookie).then((r) => body<{ held: { action: string; to?: string }[] }>(r).held.filter((x) => x.action === "duty"));
    expect((await held()).map((x) => x.to)).toEqual(["internal_auditor"]);
    await scim("PATCH", `Groups/${testers}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "remove", path: "members" }] });
    expect(await held()).toEqual([]); expect(log("scim.held.superseded").length).toBeGreaterThan(0);
  });
  it("maps a group again after its mapping was taken away", async () => {
    const { jordan, casey, token } = await ready();
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const g = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Risk team", [a]))).id;
    const shown = async () => body<{ groups: { id: string; role?: string }[] }>(await call("GET", "ws/data/scim-groups", {}, jordan.cookie)).groups.find((x) => x.id === g)!.role ?? "";
    await mapGroup(jordan.cookie, casey.cookie, g, "analyst"); expect(await roleOf(a)).toBe("analyst");
    await mapGroup(jordan.cookie, casey.cookie, g, ""); expect(await roleOf(a)).toBe("employee"); expect(await shown()).toBe("");
    expect(error(await call("POST", `ws/scim-groups/${g}/mapping`, { role: "" }, jordan.cookie))).toBe("This group is not mapped.");
    await mapGroup(jordan.cookie, casey.cookie, g, "owner"); expect(await roleOf(a)).toBe("owner"); expect(await shown()).toBe("owner");
    expect(log("scim.mapping.changed").map((x) => x.target.split(" (")[0])).toEqual(['Group "Risk team": not mapped → Risk Analyst', 'Group "Risk team": Risk Analyst → not mapped', 'Group "Risk team": not mapped → Process Owner']);
    await mapGroup(jordan.cookie, casey.cookie, g, ""); expect((await scim("DELETE", `Groups/${g}`, token, {}, { type: null })).status).toBe(204);
    expect(log("scim.group.deleted")[0].target).not.toContain("mapping");
  });
  it("removes a deleted user from their groups", async () => {
    const { token } = await ready();
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const g = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Finance", [a]))).id;
    await scim("DELETE", `Users/${a}`, token, {}, { type: null });
    expect(body<{ members: unknown[] }>(await scim("GET", `Groups/${g}`, token)).members).toEqual([]);
  });
});

/* SSO phase S6: conformance. The calls Microsoft Entra ID's provisioning service and Okta's SCIM 2.0 app send, in their order and shapes
   (Entra: filter, create with the enterprise extension, "Replace"/"Add" with string booleans, emails by filter path, group members by
   path; Okta: paged filter, create, PUT for a profile change, `replace` with a value object, group pushes). These stand in until the runs
   against real test tenants (docs/guides/SCIM_SETUP.md). Synthetic people and domains only. */
const ENTERPRISE = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
const USER_URN = "urn:ietf:params:scim:schemas:core:2.0:User";
const GROUP_URN = "urn:ietf:params:scim:schemas:core:2.0:Group";
type List = { schemas: string[]; totalResults: number; startIndex: number; itemsPerPage: number; Resources: { id: string; userName?: string; displayName?: string; active?: boolean }[] };
const scimErr = (r: Res) => r.body as { schemas: string[]; status: string; scimType?: string; detail: string };

describe("conformance: Microsoft Entra ID", () => {
  it("matches, creates, updates, disables and deletes a user as Entra does", async () => {
    const { token } = await ready();
    // 1. match on userName (Entra's default matching attribute), then on externalId
    const none = body<List>(await scim("GET", 'Users?filter=userName eq "Avery.Stone@ACME-sso.example"', token));
    expect(none).toMatchObject({ schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"], totalResults: 0, Resources: [] });
    // 2. create: the enterprise extension, emails, a formatted name, roles; attributes Selvara does not keep are ignored
    const made = await scim("POST", "Users", token, {
      schemas: [USER_URN, ENTERPRISE], externalId: "0a1b2c3d-0000-4000-8000-000000000001", userName: "Avery.Stone@acme-sso.example", active: true,
      displayName: "Avery Stone", emails: [{ primary: true, type: "work", value: "Avery.Stone@acme-sso.example" }], name: { formatted: "Avery Stone", familyName: "Stone", givenName: "Avery" },
      title: "Analyst", roles: [], [ENTERPRISE]: { department: "Risk", manager: { value: "0a1b2c3d-0000-4000-8000-000000000009" } },
    });
    expect(made.status).toBe(201);
    const u = body<{ id: string; userName: string; externalId: string; active: boolean; meta: { resourceType: string; location: string } }>(made);
    expect(u).toMatchObject({ userName: "avery.stone@acme-sso.example", externalId: "0a1b2c3d-0000-4000-8000-000000000001", active: true, meta: { resourceType: "User" } });
    expect(u.meta.location).toBe(`${ORIGIN}/api/scim/v2/Users/${u.id}`);
    expect(body<List>(await scim("GET", 'Users?filter=userName eq "Avery.Stone@ACME-sso.example"', token)).totalResults).toBe(1); // userName is not case exact
    expect(body<List>(await scim("GET", 'Users?filter=externalId eq "0a1b2c3d-0000-4000-8000-000000000001"', token)).Resources[0].id).toBe(u.id);
    // 3. a repeated create is a conflict (Entra then matches again)
    expect(scimErr(await scim("POST", "Users", token, newUser("avery.stone@acme-sso.example")))).toMatchObject({ status: "409", scimType: "uniqueness" });
    // 4. attribute updates: "Replace" and "Add", a name part, the department path, the email by filter path (unchanged), a string boolean
    const upd = await scim("PATCH", `Users/${u.id}`, token, { schemas: [SCIM_PATCH], Operations: [
      { op: "Replace", path: "name.givenName", value: "Avery J." }, { op: "Add", path: `${ENTERPRISE}:department`, value: "Compliance" },
      { op: "Replace", path: 'emails[type eq "work"].value', value: "Avery.Stone@acme-sso.example" }, { op: "Replace", path: "active", value: "True" },
      { op: "Add", path: "emails", value: [{ type: "work", primary: true, value: "avery.stone@acme-sso.example" }] },
    ] });
    expect(upd.status).toBe(200); expect(body<{ name: { givenName: string } }>(upd).name.givenName).toBe("Avery J.");
    // 5. a changed userName is refused with mutability (map an attribute that does not change; the guide says which)
    expect(scimErr(await scim("PATCH", `Users/${u.id}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "Replace", path: "userName", value: "a.stone@acme-sso.example" }] }))).toMatchObject({ status: "400", scimType: "mutability" });
    // 6. disable ("False" as a string), get, delete; a missing user is 404 in SCIM's error shape
    expect((await scim("PATCH", `Users/${u.id}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "Replace", path: "active", value: "False" }] })).status).toBe(200);
    expect(body<{ active: boolean }>(await scim("GET", `Users/${u.id}`, token)).active).toBe(false);
    expect((await scim("DELETE", `Users/${u.id}`, token, {}, { type: null })).status).toBe(204);
    expect(scimErr(await scim("GET", `Users/${u.id}`, token))).toMatchObject({ schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"], status: "404" });
  });
  it("matches a group by displayName without members, creates it, and changes members and name as Entra does", async () => {
    const { token } = await ready();
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const b = body<{ id: string }>(await scim("POST", "Users", token, newUser("blake@acme-sso.example"))).id;
    expect(body<List>(await scim("GET", 'Groups?excludedAttributes=members&filter=displayName eq "Risk Team"', token)).totalResults).toBe(0);
    const made = await scim("POST", "Groups", token, { schemas: [GROUP_URN], externalId: "6f0c0000-0000-4000-8000-000000000001", displayName: "Risk Team", members: [] });
    expect(made.status).toBe(201); const g = body<{ id: string }>(made).id;
    expect(body<List>(await scim("GET", 'Groups?excludedAttributes=members&filter=displayName eq "Risk Team"', token)).Resources[0].id).toBe(g);
    expect((await scim("PATCH", `Groups/${g}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "Add", path: "members", value: [{ value: a }, { value: b }] }] })).status).toBe(200);
    expect((await scim("PATCH", `Groups/${g}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "Remove", path: "members", value: [{ value: a }] }, { op: "Replace", path: "displayName", value: "Risk & Compliance" }] })).status).toBe(200);
    const got = body<{ displayName: string; members: { value: string }[] }>(await scim("GET", `Groups/${g}`, token));
    expect(got.displayName).toBe("Risk & Compliance"); expect(got.members.map((m) => m.value)).toEqual([b]);
    expect((await scim("DELETE", `Groups/${g}`, token, {}, { type: null })).status).toBe(204);
    expect(scimErr(await scim("GET", `Groups/${g}`, token)).status).toBe("404");
  });
});

describe("conformance: Okta", () => {
  it("pages, creates, replaces with PUT, deactivates and reactivates a user as Okta does", async () => {
    const { token } = await ready();
    // Okta's import and its test: a paged list, then a filter with startIndex and count
    const empty = body<List>(await scim("GET", "Users?startIndex=1&count=2", token));
    expect(empty).toMatchObject({ totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] });
    expect(body<List>(await scim("GET", 'Users?filter=userName eq "blake@acme-sso.example"&startIndex=1&count=100', token)).totalResults).toBe(0);
    const made = await scim("POST", "Users", token, {
      schemas: [USER_URN], userName: "blake@acme-sso.example", name: { givenName: "Blake", familyName: "Rowe" }, emails: [{ primary: true, value: "blake@acme-sso.example", type: "work" }],
      displayName: "Blake Rowe", locale: "en-US", externalId: "00u1abcdEFGH", groups: [], password: "not-kept-Selvara-ignores-it-1", active: true,
    });
    expect(made.status).toBe(201); const id = body<{ id: string }>(made).id;
    for (const n of ["casey", "drew"]) await scim("POST", "Users", token, newUser(`${n}@acme-sso.example`));
    const p1 = body<List>(await scim("GET", "Users?startIndex=1&count=2", token)); const p2 = body<List>(await scim("GET", "Users?startIndex=3&count=2", token));
    expect([p1.totalResults, p1.itemsPerPage, p2.startIndex, p2.itemsPerPage]).toEqual([3, 2, 3, 1]);
    expect(new Set([...p1.Resources, ...p2.Resources].map((x) => x.id)).size).toBe(3);
    // a profile change: Okta sends the whole user with PUT (id included)
    const put = await scim("PUT", `Users/${id}`, token, { schemas: [USER_URN], id, userName: "blake@acme-sso.example", name: { givenName: "Blake", familyName: "Rowe-Hart" }, emails: [{ primary: true, value: "blake@acme-sso.example", type: "work" }], active: true });
    expect(put.status).toBe(200); expect(body<{ name: { familyName: string } }>(put).name.familyName).toBe("Rowe-Hart");
    // deactivate and reactivate with a value object
    expect((await scim("PATCH", `Users/${id}`, token, deactivateOkta)).status).toBe(200);
    expect((await memberOf(id))?.status).not.toBe("Active");
    expect((await scim("PATCH", `Users/${id}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "replace", value: { active: true } }] })).status).toBe(200);
    expect((await memberOf(id))?.status).toBe("Active");
    // Okta's checks: a random id is 404; an unknown filter is 400 invalidFilter, never the whole list
    expect(scimErr(await scim("GET", "Users/00000000-0000-4000-8000-0000000000ff", token)).status).toBe("404");
    expect(scimErr(await scim("GET", 'Users?filter=title eq "x"', token))).toMatchObject({ status: "400", scimType: "invalidFilter" });
  });
  it("pushes a group, renames it with a value object, adds and removes members, and deletes it as Okta does", async () => {
    const { token } = await ready();
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const b = body<{ id: string }>(await scim("POST", "Users", token, newUser("blake@acme-sso.example"))).id;
    expect(body<List>(await scim("GET", 'Groups?filter=displayName eq "Finance"&startIndex=1&count=100', token)).totalResults).toBe(0);
    const made = await scim("POST", "Groups", token, { schemas: [GROUP_URN], displayName: "Finance", members: [{ value: a, display: "avery@acme-sso.example" }] });
    expect(made.status).toBe(201); const g = body<{ id: string }>(made).id;
    expect((await scim("PATCH", `Groups/${g}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "replace", value: { id: g, displayName: "Finance EU" } }] })).status).toBe(200);
    expect((await scim("PATCH", `Groups/${g}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "add", path: "members", value: [{ value: b, display: "blake@acme-sso.example" }] }] })).status).toBe(200);
    expect((await scim("PATCH", `Groups/${g}`, token, { schemas: [SCIM_PATCH], Operations: [{ op: "remove", path: `members[value eq "${a}"]` }] })).status).toBe(200);
    // Okta's full push: PUT with every member
    expect((await scim("PUT", `Groups/${g}`, token, { schemas: [GROUP_URN], id: g, displayName: "Finance EU", members: [{ value: a }, { value: b }] })).status).toBe(200);
    const list = body<List & { Resources: { members?: { value: string }[] }[] }>(await scim("GET", "Groups?startIndex=1&count=100", token));
    expect(list.Resources[0]).toMatchObject({ id: g, displayName: "Finance EU" }); expect(list.Resources[0].members?.map((m) => m.value).sort()).toEqual([a, b].sort());
    expect((await scim("DELETE", `Groups/${g}`, token, {}, { type: null })).status).toBe(204);
  });
});

describe("conformance: both", () => {
  it("answers discovery, and errors in SCIM's shape", async () => {
    const { token } = await ready();
    const spc = body<{ patch: { supported: boolean }; bulk: { supported: boolean }; filter: { supported: boolean; maxResults: number }; authenticationSchemes: { type: string }[] }>(await scim("GET", "ServiceProviderConfig", token));
    expect(spc).toMatchObject({ patch: { supported: true }, bulk: { supported: false }, filter: { supported: true, maxResults: 200 } }); expect(spc.authenticationSchemes[0].type).toBe("oauthbearertoken");
    expect(body<List>(await scim("GET", "ResourceTypes", token)).Resources.map((x) => x.id)).toEqual(["User", "Group"]);
    expect(body<List>(await scim("GET", "Schemas", token)).totalResults).toBe(2);
    // a wrong token, a wrong type, an unknown operation and a bad body all answer with SCIM's error message
    for (const r of [await scim("GET", "Users", "scim_acme-eu_x_" + "a".repeat(43)), await scim("POST", "Users", token, newUser("e@acme-sso.example"), { type: "text/plain" }),
      await scim("PATCH", "Users/x", token, { schemas: [SCIM_PATCH], Operations: [{ op: "move", path: "active", value: false }] })]) {
      expect(scimErr(r).schemas).toEqual(["urn:ietf:params:scim:api:messages:2.0:Error"]); expect(Number(scimErr(r).status)).toBe(r.status);
    }
  });
});

describe("no free seat (SOD_MATRIX section 39)", () => {
  it("answers the identity provider 409, records it once with the address masked, and tells the company's admins once a day", async () => {
    const { jordan, token } = await ready(); const P = REFERENCE_PRICES.plans.Professional; const was = P.seats; P.seats = 2;
    try {
      for (let k = 0; k < 3; k++) { const r = await scim("POST", "Users", token, newUser("avery@acme-sso.example")); expect(r.status).toBe(409); expect(JSON.stringify(r.body)).toMatch(/2 seats/); }
      expect(log("member.join.refused")).toHaveLength(1); expect(log("member.join.refused")[0].target).toMatch(/^a•+@acme-sso\.example: no free seat \(SCIM provisioning\)$/);
      expect(store.notices.filter((n) => n.userId === jordan.id && /could not join/.test(n.text))).toHaveLength(1);
    } finally { P.seats = was; }
  });
});
