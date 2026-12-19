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
import { seatBlock, seatCounts } from "@/lib/seats";
import { seatRefusalAsCompany } from "@/server/seats";

/* The plan's seat limit on the server (gap G4; ROLE_JOURNEYS_REVIEW G11). Synthetic people and companies only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
beforeEach(() => {
  clock = 1_800_000_000_000;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), pstore: new MemoryPlatStore(store),
    site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7",
  cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } } as Req);
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const error = (r: Res) => (r.body as { error?: string }).error ?? "";
async function person(email: string, name: string, role: string | null, status: "Active" | "Pending" = "Active") {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); if (role) dir.addMember(ACME, id, role, status);
  return id;
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(auth.secretOf(email)!, clock) });
  return cookieOf(v);
}
async function plan(name: string) {
  await (d.pstore as MemoryPlatStore).tx({ id: null, name: "test", ip: "test" }, clock, async (t) => {
    const acc: Account = { tenantId: ACME, ref: ACME.slice(-4), company: "Acme Test Co", plan: name, cycle: "Monthly", currency: "USD", country: "US", contact: { name: "Robin Vale", email: "robin@company.example" },
      address: "1 Test Street", method: "Invoice and bank transfer", status: "Active", nextPeriod: "2027-02-01", createdBy: "test", at: clock };
    await t.insert("billing-account", ACME, ACME, acc);
  });
}

describe("the rule", () => {
  it("counts internal roles only and refuses the seat past the limit", () => {
    expect(seatCounts("auditor")).toBe(false); expect(seatCounts("vendor")).toBe(false); expect(seatCounts("viewer")).toBe(false); expect(seatCounts("employee")).toBe(true);
    expect(seatBlock(null, "employee")).toBeNull();
    expect(seatBlock({ plan: "Starter", seats: 5, used: 4 }, "employee")).toBeNull();
    expect(seatBlock({ plan: "Starter", seats: 5, used: 5 }, "employee")).toMatch(/Starter plan includes 5 seats, and 5 are taken/);
    expect(seatBlock({ plan: "Starter", seats: 5, used: 9 }, "auditor")).toBeNull();
  });
});

describe("on the server", () => {
  it("a company without a billing account has no limit", async () => {
    await person("ada@company.example", "Ada Quill", "admin");
    for (let i = 0; i < 5; i++) await person(`m${i}@company.example`, `Member ${i}`, "employee");
    const c = await signIn("ada@company.example");
    expect((await call("POST", "team/invitations", { email: "new@company.example", role: "employee" }, c)).status).toBe(200);
  });
  it("Starter (5 seats): invitations count, outside roles do not, a join and a role change into a seat are refused when full", async () => {
    await plan("Starter");
    await person("ada@company.example", "Ada Quill", "admin");
    for (let i = 0; i < 3; i++) await person(`m${i}@company.example`, `Member ${i}`, "employee");
    const viewer = await person("vic@company.example", "Vic Lowe", "viewer");
    const asker = await person("pat@company.example", "Pat Rowe", "employee", "Pending");
    const c = await signIn("ada@company.example");
    expect((await call("POST", "team/invitations", { email: "fifth@company.example", role: "employee" }, c)).status).toBe(200); // 4 + 1 = 5
    const full = await call("POST", "team/invitations", { email: "sixth@company.example", role: "employee" }, c);
    expect(full.status).toBe(409); expect(error(full)).toMatch(/Starter plan includes 5 seats, and 5 are taken/);
    expect((await call("POST", "team/invitations", { email: "aud@audit.example", role: "auditor" }, c)).status).toBe(200); // no seat
    const join = await call("POST", `team/join-requests/${asker}/approve`, { reason: "Joins the compliance team" }, c);
    expect(join.status).toBe(409); expect(error(join)).toMatch(/seats/);
    const role = await call("POST", `team/members/${viewer}/role`, { role: "employee" }, c);
    expect(role.status).toBe(409); expect(error(role)).toMatch(/seats/);
    // a seat comes back when an invitation is revoked
    const inv = ((await call("GET", "team/invitations", {}, c)).body as { id: string; email: string }[]).find((x) => x.email === "fifth@company.example")!;
    expect((await call("POST", `team/invitations/${inv.id}/revoke`, {}, c)).status).toBe(204);
    expect((await call("POST", `team/join-requests/${asker}/approve`, { reason: "Joins the compliance team" }, c)).status).toBe(200);
  });
  it("provisioning (SCIM, single sign-on) reads as the company and is refused when full", async () => {
    await plan("Starter");
    await person("ada@company.example", "Ada Quill", "admin");
    for (let i = 0; i < 3; i++) await person(`m${i}@company.example`, `Member ${i}`, "employee");
    expect(await seatRefusalAsCompany(d, ACME, "member")).toBeNull();
    await person("m3@company.example", "Member 3", "employee");
    expect(await seatRefusalAsCompany(d, ACME, "member")).toMatch(/5 are taken/);
  });
});
