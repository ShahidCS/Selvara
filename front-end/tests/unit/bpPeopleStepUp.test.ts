import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { BULK } from "@/server/ws/exports";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { ORDINARY_KINDS, approvalNeedsStepUp, approvePurpose, dutyPurpose, rolePurpose } from "@/lib/privilegedRequests";
import { validPurpose } from "@/lib/exportPolicy";
import { SERVER_KINDS } from "@/lib/rulesWs";
import { demoDecision } from "@/services/identity";
import { mintStepUp } from "./confirmedHandle";

/* BP-029: approving a privileged request, and asking for a role or duty change, needs a step-up for exactly that request or change. Here with
   the server's own `handle`, so every refusal is seen; the other server tests confirm through confirmedHandle.ts. Synthetic people only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let files: MemoryFileStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); files = new MemoryFileStore();
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); 
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files, site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, raw?: Uint8Array): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, raw,
    headers: { origin: ORIGIN, "content-type": raw ? "application/octet-stream" : "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const body = <T,>(r: Res) => r.body as T;
/** WS1: a step-up with the person's authenticator app (password and a fresh code), for one delegation change. */
const stepUp = async (email: string, cookie: string, purpose: string) => body<{ token: string }>(await call("POST", "me/step-up", { purpose, method: "totp", password: PW, code: await code(email) }, cookie)).token;


async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, priya };
}
const R = { reason: "Checked against the request" };
const needs = (r: Res) => ({ status: r.status, ...(r.body as { code?: string; purpose?: string }) });
const asks = (purpose: string) => expect.objectContaining({ status: 403, code: "STEP_UP_REQUIRED", purpose });
type P = { id: string; cookie: string };
/** A workspace request of this kind, asked by one person, for another to decide. */
const ask = (by: P, name: string, kind: string, payload: Record<string, unknown> = {}) => d.ws.tx({ id: by.id, name, role: "admin", tenantId: ACME, ip: "" }, clock, (t) => t.request({ kind, title: kind, subject: "X-1", payload, needs: 1, approverRoles: ["admin", "owner"], forbid: [], ttlMs: 3 * 86400_000 }));

describe("the list, by exclusion", () => {
  it("every kind that is not ordinary is privileged, a kind nobody has listed too", () => {
    for (const k of ["team-role", "team-duty", "team-invite", "team-owner", "team-setting", "team-retention", "team-hold", "team-network", "team-resume", "api.key", "api.webhook", "integration.connect", "sso.connection", "scim.token", "platform-company-close", "offboard", "mfa-reset-member", "access-request", "some.new.kind"]) expect(approvalNeedsStepUp(k), k).toBe(true);
    for (const k of ORDINARY_KINDS) expect(approvalNeedsStepUp(k)).toBe(false);
  });
  it("the ordinary list is reviewed by hand: a change to it changes this one", () => {
    expect([...ORDINARY_KINDS].sort()).toEqual(["ai.archive", "ai.guardrail", "control.exception", "control.restore", "evidence.delete", "incident.close", "issue.close", "policy.approve", "policy.emergency", "q.publish", "q.send", "report.distribution", "risk.acceptance.committee", "risk.acceptance.second", "risk.board-evidence", "risk.import", "risk.owner-acceptance", "ropa.retire", "ropa.version", "trust.nda", "trust.public-page", "trust.publish", "trust.section-controls", "vendor.gate", "vendor.request.critical", "vendor.tier", "vendor.waiver"]);
    expect(SERVER_KINDS.some((k) => approvalNeedsStepUp(k))).toBe(true);
  });
  it("purposes are valid and name one request or one change", () => {
    const id = "0b2f6f0e-1111-4222-8333-444455556666";
    const all = [approvePurpose(id), rolePurpose(id, "billing_admin"), dutyPurpose(id, "compliance_lead", true), dutyPurpose(id, "compliance_lead", false)];
    expect(all.every(validPurpose)).toBe(true); expect(new Set(all).size).toBe(4);
  });
  it("no bulk action decides a request", () => {
    const paths = Object.values(BULK).map((x) => x.route); expect(paths.length).toBeGreaterThan(3);
    for (const p of paths) expect(p).not.toMatch(/approv|four-eyes|decision|decide|scim-held/);
  });
});

describe("on the server", () => {
  it("a role change: asked for and approved, each with its own confirmation; a token is for one change, once, and for its session", async () => {
    const { jordan, casey, priya } = await team(); const path = `team/members/${priya.id}/role`;
    expect(needs(await call("POST", path, { role: "analyst" }, jordan.cookie))).toEqual(asks(rolePurpose(priya.id, "analyst")));
    expect(dir.memberships.find((m) => m.userId === priya.id)!.role).toBe("employee"); // nothing changed
    // a real confirmation with the authenticator app
    const token = await stepUp("jordan@acme.example", jordan.cookie, rolePurpose(priya.id, "analyst"));
    expect((await call("POST", path, { role: "admin", stepUp: token }, jordan.cookie)).status).toBe(403); // for another role
    expect((await call("POST", path, { role: "analyst", stepUp: token }, jordan.cookie)).status).toBe(403); // used up by that try
    expect((await call("POST", path, { role: "analyst", stepUp: await mintStepUp(d, casey.cookie, rolePurpose(priya.id, "analyst")) }, jordan.cookie)).status).toBe(403); // someone else's
    expect((await call("POST", path, { role: "analyst", stepUp: await mintStepUp(d, jordan.cookie, rolePurpose(priya.id, "analyst")) }, jordan.cookie)).status).toBe(200);
    const req = body<{ id: string }>(await call("POST", path, { role: "admin", stepUp: await mintStepUp(d, jordan.cookie, rolePurpose(priya.id, "admin")) }, jordan.cookie)).id;
    expect(needs(await call("POST", `team/approvals/${req}/approve`, R, casey.cookie))).toEqual(asks(approvePurpose(req)));
    expect((await call("POST", `team/approvals/${req}/approve`, { ...R, stepUp: await mintStepUp(d, casey.cookie, approvePurpose("another")) }, casey.cookie)).status).toBe(403); // for another request
    expect(dir.requests.find((x) => x.id === req)!.status).toBe("Pending");
    expect((await call("POST", `team/approvals/${req}/approve`, { ...R, stepUp: await mintStepUp(d, casey.cookie, approvePurpose(req)) }, casey.cookie)).status).toBe(200);
    expect(dir.memberships.find((m) => m.userId === priya.id)!.role).toBe("admin");
  });
  it("adding and taking away a duty", async () => {
    const { jordan, casey, priya } = await team(); const path = `team/members/${casey.id}/duties`;
    const on = await call("POST", path, { duty: "control_tester", on: true, reason: "Covers the tests this quarter" }, jordan.cookie);
    expect(needs(on)).toEqual(asks(dutyPurpose(casey.id, "control_tester", true)));
    const given = await call("POST", path, { duty: "control_tester", on: true, reason: "Covers the tests this quarter", stepUp: await mintStepUp(d, jordan.cookie, dutyPurpose(casey.id, "control_tester", true)) }, jordan.cookie);
    expect(given.status).toBeLessThan(300);
    expect(needs(await call("POST", path, { duty: "control_tester", on: false, reason: "The quarter has ended now" }, jordan.cookie))).toEqual(asks(dutyPurpose(casey.id, "control_tester", false)));
    expect(priya.id).toBeTruthy();
  });
  it("workspace requests: a privileged kind asks on its own route, an ordinary one does not; rejecting never asks", async () => {
    const { jordan, casey } = await team();
    for (const kind of ["api.key", "api.webhook", "integration.connect"]) {
      const a = await ask(jordan, "Jordan Avery", kind);
      expect(needs(await call("POST", `ws/four-eyes/${a.id}/approve`, R, casey.cookie)), kind).toEqual(asks(approvePurpose(a.id)));
      expect((await d.ws.tx({ id: casey.id, name: "x", role: "admin", tenantId: ACME, ip: "" }, clock, (t) => t.approval(a.id, [kind])))!.votes).toHaveLength(0);
      const no = await call("POST", `ws/four-eyes/${a.id}/reject`, R, casey.cookie); expect(needs(no).code, kind).toBeUndefined();
    }
    const off = await ask(jordan, "Jordan Avery", "offboard", { personId: "PP-1", person: "Sam", member: false, transferToId: jordan.id, transferTo: "Jordan Avery" });
    expect(needs(await call("POST", `ws/approvals/${off.id}/approve`, R, casey.cookie))).toEqual(asks(approvePurpose(off.id)));
    const ordinary = await ask(jordan, "Jordan Avery", "ropa.retire", { id: "RA-404" });
    expect(needs(await call("POST", `ws/four-eyes/${ordinary.id}/approve`, R, casey.cookie)).code).toBeUndefined();
  });
  it("someone who may not decide is told why, not asked to confirm", async () => {
    const { jordan } = await team(); const a = await ask(jordan, "Jordan Avery", "api.key");
    const r = await call("POST", `ws/four-eyes/${a.id}/approve`, R, jordan.cookie); expect(r.status).toBe(403); expect(needs(r).code).toBeUndefined();
  });
  it("one authenticator code confirms one change, also when two requests arrive together", async () => {
    const { jordan } = await team(); const c = await code("jordan@acme.example");
    const both = await Promise.all(["delegation:create", "delegation:end"].map((purpose) => call("POST", "me/step-up", { purpose, method: "totp", password: PW, code: c }, jordan.cookie)));
    expect(both.map((x) => x.status).sort()).toEqual([200, 400]);
    expect(body<{ error: string }>(both.find((x) => x.status === 400)!).error).toMatch(/already used/);
  });
  it("without a second factor, the confirmation answers with what to do", async () => {
    const { casey, priya } = await team(); await auth.resetMfa(casey.id);
    const r = await call("GET", `me/step-up?purpose=${encodeURIComponent(rolePurpose(priya.id, "analyst"))}`, {}, casey.cookie);
    const post = await call("POST", "me/step-up", { purpose: rolePurpose(priya.id, "analyst"), method: "totp", password: PW, code: "123456" }, casey.cookie);
    const hit = [r, post].find((x) => (x.body as { code?: string } | undefined)?.code === "STEP_UP_NO_FACTOR");
    expect(hit?.status).toBe(409); expect((hit!.body as { error: string }).error).toMatch(/^This change needs .* Add one under Your account/);
  });
});

describe("in the browser", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });
  it("asks for the confirmation and sends the same change once more; cancelled, the refusal stands", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_MODE", "http"); vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/api"); vi.resetModules(); const { apiFetch, onStepUpNeeded } = await import("@/services/http");
    const sent: Record<string, unknown>[] = []; const J = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => { const b = JSON.parse(String(init.body)); sent.push(b); return b.stepUp ? J(200, { status: "Approved" }) : J(403, { error: "Confirm", code: "STEP_UP_REQUIRED", purpose: "approve:r-1" }); });
    const asked: string[] = []; onStepUpNeeded(async (p) => { asked.push(p); return "tok"; });
    expect(await apiFetch("/team/approvals/1/approve", { method: "POST", body: JSON.stringify(R) })).toEqual({ status: "Approved" });
    expect(asked).toEqual(["approve:r-1"]); expect(sent).toEqual([R, { ...R, stepUp: "tok" }]);
    onStepUpNeeded(async () => null);
    await expect(apiFetch("/team/approvals/1/approve", { method: "POST", body: JSON.stringify(R) })).rejects.toMatchObject({ status: 403 });
  });
  it("the demonstration follows the same rule", async () => {
    let done = 0; const decide = () => { done++; return "ok"; };
    await expect(Promise.resolve(demoDecision({ id: "AP-1", kind: "team-role" }, true, null, R.reason, decide))).rejects.toMatchObject({ status: 403 }); expect(done).toBe(0);
    await demoDecision({ id: "AP-1", kind: "team-role" }, false, null, R.reason, decide); await demoDecision({ id: "AP-2", kind: "issue.close" }, true, null, R.reason, decide); expect(done).toBe(2);
  });
});
