import { beforeEach, describe, expect, it, vi } from "vitest";

/* Low findings, batch 1: the production screens offer only what the server allows. The screens themselves are exercised in
   e2e/api/low-batch1.api.spec.ts; these tests pin the pieces they rely on: the MFA screen's routes (GAP-080), the member list's `self`
   mark (GAP-042, GAP-058), and reasons the screens show in the server's own words (GAP-007, GAP-039, GAP-058). Synthetic people only. */
const http = vi.hoisted(() => ({ apiFetch: vi.fn(async () => ({ status: "Withdrawn" })) }));
vi.mock("@/services/http", async (orig) => ({ ...(await orig<typeof import("@/services/http")>()), apiFetch: http.apiFetch }));

import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { appStore } from "@/lib/store";
import { COMMITMENT_SELF_REVIEW_BLOCK, INTEGRATION_DEACTIVATE_BLOCK, INTEGRATION_RESULT_BLOCK, isIntegrationTest } from "@/lib/rulesWs";
import { myMemberId } from "@/components/kit/MemberSelect";
import { decideMfaRequest } from "@/services/platform";
import { whyCannotRequestMfaReset } from "@/services/people";
import { AUDIT_LOCKED, whyLocked } from "@/services/audits";

const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
  http.apiFetch.mockClear();
});
const PW = "Lantern-orbit-Quince-71";
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
};
async function code(email: string) {
  const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(auth.secretOf(email)!, clock);
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}

describe("GAP-080: the MFA screen's routes", () => {
  it("a withdrawal goes to the staff route (no elevation); approve and reject stay on the elevated decision route", async () => {
    await decideMfaRequest("AP 7", "withdraw");
    await decideMfaRequest("AP 7", "approve", "Checked the ticket and the caller");
    await decideMfaRequest("AP 7", "reject", "The caller could not be verified");
    expect(http.apiFetch.mock.calls.map((c) => (c as unknown as [string])[0])).toEqual(["/admin/mfa/requests/AP%207/withdraw", "/admin/approvals/AP%207/approve", "/admin/approvals/AP%207/reject"]);
  });
});

describe("GAP-042 and GAP-058: the member list marks the signed-in person", () => {
  it("each person's own entry carries self, nobody else's; the screens take their id from it, not from a name", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const twin = await member("jordan.b@acme.example", "admin", "Jordan Avery"); // same name: a name match would pick either
    const list = (await call("GET", "ws/members", {}, twin.cookie)).body as { id: string; self?: boolean }[];
    expect(list.filter((m) => m.self).map((m) => m.id)).toEqual([twin.id]);
    expect(myMemberId(list.map((m) => ({ ...m, name: "Jordan Avery", role: "admin" })))).toBe(twin.id);
    expect(((await call("GET", "ws/members", {}, jordan.cookie)).body as { id: string; self?: boolean }[]).find((m) => m.self)!.id).toBe(jordan.id);
  });
  it("the server still refuses recording or revoking one's own access, and reviewing one's own import, whatever a screen offers", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const owen = await member("owen@acme.example", "owner", "Owen Hart");
    expect((await call("POST", "ws/access/grants", { userId: jordan.id, system: "Payroll", level: "Read", reason: "Seen in the payroll admin page" }, jordan.cookie)).status).toBe(403);
    expect((await call("POST", "ws/access/grants", { userId: jordan.id, system: "Payroll", level: "Read", reason: "Seen in the payroll admin page" }, owen.cookie)).status).toBe(204);
    const grant = ((await call("GET", "ws/data/access", {}, jordan.cookie)).body as { grants: { id: string; userId: string }[] }).grants.find((g) => g.userId === jordan.id)!;
    expect((await call("POST", `ws/access/grants/${grant.id}/revoke`, { reason: "No longer needed for payroll" }, jordan.cookie)).status).toBe(403);
    const made = await call("POST", "ws/commitments", { name: "Example customer DPA", detail: "Imported contract" }, jordan.cookie);
    const id = (made.body as { id: string }).id;
    const self = await call("POST", `ws/commitments/${id}/review`, { note: "Read the notice and liability terms" }, jordan.cookie);
    expect([self.status, (self.body as { error: string }).error]).toEqual([403, COMMITMENT_SELF_REVIEW_BLOCK]);
    expect((await call("POST", `ws/commitments/${id}/review`, { note: "Read the notice and liability terms" }, owen.cookie)).status).toBe(200);
  });
});

describe("reasons shown in the server's own words", () => {
  it("GAP-007: integration tests are recognised by their id, and the two refusals are the shared ones", () => {
    expect([isIntegrationTest("AT-12"), isIntegrationTest("T-12")]).toEqual([true, false]);
    expect(INTEGRATION_RESULT_BLOCK).toMatch(/Sync it in Integrations/); expect(INTEGRATION_DEACTIVATE_BLOCK).toMatch(/Disconnect the integration/);
  });
  it("GAP-039: only a Company Admin may request a member MFA reset; an Owner is told why", () => {
    appStore.set({ role: "owner" }); expect(whyCannotRequestMfaReset()).toBe("Not permitted: request a member MFA reset requires admin.");
    appStore.set({ role: "admin" }); expect(whyCannotRequestMfaReset()).toBeNull();
  });
  it("GAP-026: a complete engagement is locked with the server's words; others are not", () => {
    expect(whyLocked({ stage: "Complete" })).toBe(AUDIT_LOCKED); expect(AUDIT_LOCKED).toBe("This engagement is complete and locked.");
    expect(whyLocked({ stage: "Reporting" })).toBeNull();
  });
});
