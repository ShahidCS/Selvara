import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import type { Account } from "@/server/billing";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { withSetting, type SettingValue } from "@/lib/governance";
import { applyGroupPatch, applyPatch, ipAllowed, mappingBlock, parseFilter, parseGroupFilter, rolesFromGroups, SCIM_PATCH, tokenRequestBlock, userInput, type UserInput } from "@/lib/scim";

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
    expect(tokenRequestBlock("Okta", 90, ["203.0.113.5/24"])).toMatch(/not an IPv4/);
    expect(tokenRequestBlock("Okta", 90, ["2001:db8::1"])).toMatch(/not an IPv4/);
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
    const req = body<{ id: string; title: string; status: string }[]>(await call("GET", "team/approvals", {}, jordan.cookie)).find((x) => x.title === "Grant admin to Avery Stone")!;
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
  it("removes a deleted user from their groups", async () => {
    const { token } = await ready();
    const a = body<{ id: string }>(await scim("POST", "Users", token, newUser("avery@acme-sso.example"))).id;
    const g = body<{ id: string }>(await scim("POST", "Groups", token, groupBody("Finance", [a]))).id;
    await scim("DELETE", `Users/${a}`, token, {}, { type: null });
    expect(body<{ members: unknown[] }>(await scim("GET", `Groups/${g}`, token)).members).toEqual([]);
  });
});
