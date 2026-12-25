import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { netCovers, trustedNetBlock, TRUSTED_NETS_MAX, validNet } from "@/lib/trustedNets";

/* Low findings, batch 9c (owner decision 13): GAP-064, trusted office networks per company on the server (migration 0029; CONTROLS AUTH-07;
   SOD_MATRIX section 12). A company admin requests one; a different company admin approves it (team-network); removing one is immediate. A
   trusted network lifts the network block and the challenge step for that company's own members only: accounts still lock, MFA still applies,
   and platform staff are never exempt. Synthetic people and documentation-range addresses only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
const HOME = "198.51.100.7"; const OFFICE = "203.0.113.40"; const OFFICE_NET = "203.0.113.0/24"; const HOSTING = "192.0.2.15";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = ""; let GLOBEX = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co"); GLOBEX = dir.addCompany("globex-eu", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, ip = HOME): Promise<Res> =>
  handle(d, { method, path: path.split("/"), body, ip, cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
const body = (r: Res) => r.body as Record<string, unknown>;
/** A person with an account and a profile, a member of `company` (none: no membership). */
async function person(email: string, name: string, company: string | null, role = "employee") {
  const id = await auth.createUser(email, PW, name); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: name, status: "Active", requestedAt: clock }); if (company) dir.addMember(company, id, role);
  return id;
}
/** Signs a member in from home (MFA included) and returns the session cookie. */
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000; used.set(email, Math.floor(clock / 30_000));
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(auth.secretOf(email)!, clock) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
const member = async (email: string, role: string, name: string, company = ACME) => { await person(email, name, company, role); return signIn(email); };
const log = (action: string) => store.auditLog.filter((x) => x.action === action).map((x) => x.target);
const pendingId = async (cookie: string) => ((await call("GET", "team/approvals", {}, cookie)).body as { id: string; kind: string; status: string }[]).find((x) => x.kind === "team-network" && x.status === "Pending")!.id;
/** The address is blocked for 5 minutes, as 10 failures from it would (server/core.ts ipFail). */
const blockAddress = (ip: string) => store.kvSet("ip", ip, { fails: [], level: 1, until: clock + 5 * 60_000, lastBlockAt: clock, blocks: 1, acts: {} }, 30 * 86_400_000);
const tryFrom = (ip: string, email: string, password = PW) => call("POST", "auth/sign-in", { email, password }, undefined, ip);
/** Jordan requests the office network and Casey approves it. */
async function trustOffice() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  expect((await call("POST", "team/trusted-networks", { net: OFFICE_NET, label: "Head office" }, jordan)).status).toBe(202);
  expect((await call("POST", `team/approvals/${await pendingId(casey)}/approve`, { reason: "Our office" }, casey)).status).toBe(200);
  return { jordan, casey };
}

describe("GAP-064: a company admin requests a trusted network and a different company admin approves it", () => {
  it("admins only; checked; nothing is trusted until a second admin approves; the requester can't approve their own request", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const owen = await member("owen@acme.example", "owner", "Owen Hart"); const priya = await member("priya@acme.example", "employee", "Priya Nair");
    expect((await call("GET", "team/trusted-networks", {}, owen)).status).toBe(403);
    expect((await call("POST", "team/trusted-networks", { net: OFFICE_NET, label: "Head office" }, priya)).status).toBe(403);
    expect((await call("GET", "team/trusted-networks", {})).status).toBe(401);
    for (const [net, why] of [["203.0.113.0/16", /one \/24 network/], ["203.0.113.5/24", /one \/24 network/], ["203.0.113.040", /one address/], ["not an address", /one address/]] as const)
      expect(body(await call("POST", "team/trusted-networks", { net, label: "Head office" }, jordan)).error).toMatch(why);
    expect(body(await call("POST", "team/trusted-networks", { net: OFFICE_NET, label: "HQ" }, jordan)).error).toBe("Name the office or network.");
    const alone = await call("POST", "team/trusted-networks", { net: OFFICE_NET, label: "Head office" }, jordan);
    expect(alone.status).toBe(409); expect(body(alone).error).toMatch(/No other company admin can approve this/);

    const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    const req = await call("POST", "team/trusted-networks", { net: OFFICE_NET, label: "Head office" }, jordan);
    expect(req.status).toBe(202); expect(body(req)).toMatchObject({ net: OFFICE_NET, label: "Head office", requestedBy: "Jordan Avery", status: "Pending" });
    expect(body(await call("POST", "team/trusted-networks", { net: OFFICE_NET, label: "Again" }, casey)).error).toBe("That network is already listed.");
    const before = body(await call("GET", "team/trusted-networks", {}, jordan));
    expect(before.networks).toEqual([]); expect(before.pending).toMatchObject([{ net: OFFICE_NET, label: "Head office", requestedBy: "Jordan Avery" }]);
    expect(before.yourAddress).toBe(HOME);

    const id = await pendingId(jordan);
    const own = await call("POST", `team/approvals/${id}/approve`, { reason: "Approving my own request" }, jordan); expect(own.status).toBe(403);
    expect((await call("POST", `team/approvals/${id}/approve`, { reason: "Our office" }, casey)).status).toBe(200);
    const after = body(await call("GET", "team/trusted-networks", {}, casey));
    expect(after.pending).toEqual([]);
    expect(after.networks).toMatchObject([{ net: OFFICE_NET, label: "Head office", requestedBy: "Jordan Avery", approvedBy: "Casey Morgan", at: clock }]);
    expect(log("approval.team-network.requested")).toEqual([`Trust office network ${OFFICE_NET} (Head office) (${id})`]);
    expect(log("team.network.trusted")).toEqual([`${OFFICE_NET} (Head office); requested by Jordan Avery, approved by Casey Morgan`]);
    expect(store.auditLog.filter((x) => x.action.includes("network")).every((x) => x.tenantId === ACME)).toBe(true); // the company's own log
  });

  it("a rejected, withdrawn or expired request trusts nothing; a request is checked again when it is approved; at most 20", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    await call("POST", "team/trusted-networks", { net: OFFICE_NET, label: "Head office" }, jordan);
    expect((await call("POST", `team/approvals/${await pendingId(casey)}/reject`, { reason: "Not our range" }, casey)).status).toBe(200);
    await call("POST", "team/trusted-networks", { net: OFFICE_NET, label: "Head office" }, jordan);
    expect((await call("POST", `team/approvals/${await pendingId(jordan)}/withdraw`, {}, jordan)).status).toBe(200);
    await call("POST", "team/trusted-networks", { net: OFFICE_NET, label: "Head office" }, jordan); const late = await pendingId(casey);
    clock += 73 * 3_600_000; const casey2 = await signIn("casey@acme.example"); const jordan2 = await signIn("jordan@acme.example");
    expect((await call("POST", `team/approvals/${late}/approve`, { reason: "Approving it after the deadline" }, casey2)).status).toBe(409);
    expect(body(await call("GET", "team/trusted-networks", {}, jordan2))).toMatchObject({ networks: [], pending: [] });
    expect(log("approval.team-network.rejected")).toHaveLength(1); expect(log("approval.team-network.withdrawn")).toHaveLength(1); expect(log("approval.team-network.expired")).toHaveLength(1);
    expect(log("team.network.trusted")).toEqual([]);

    // checked again on approval: the company filled its 20 places meanwhile
    await call("POST", "team/trusted-networks", { net: OFFICE_NET, label: "Head office" }, jordan2); const id = await pendingId(casey2);
    dir.nets.set(ACME, Array.from({ length: TRUSTED_NETS_MAX }, (_, i) => ({ id: `TN-${i}`, net: `198.51.100.${i + 1}`, label: `Branch ${i + 1}`, requestedBy: "Jordan Avery", approvedBy: "Casey Morgan", at: clock })));
    const full = await call("POST", `team/approvals/${id}/approve`, { reason: "Our office" }, casey2);
    expect(full.status).toBe(409); expect(body(full).error).toMatch(/at most 20 networks.*Reject this request/);
    expect(body(await call("POST", "team/trusted-networks", { net: "203.0.114.0/24", label: "Branch" }, jordan2)).error).toMatch(/at most 20 networks/);
  });

  it("removing one is immediate and audited; another company's network can't be removed", async () => {
    const { jordan } = await trustOffice();
    const globexAdmin = await member("gina@globex.example", "admin", "Gina Park", GLOBEX);
    const id = (body(await call("GET", "team/trusted-networks", {}, jordan)).networks as { id: string }[])[0].id;
    expect((await call("DELETE", `team/trusted-networks/${id}`, {}, globexAdmin)).status).toBe(404); // another company's: not found
    const gone = await call("DELETE", `team/trusted-networks/${id}`, {}, jordan);
    expect(gone.status).toBe(200); expect(body(gone)).toMatchObject({ net: OFFICE_NET, status: "Removed" });
    expect((await call("DELETE", `team/trusted-networks/${id}`, {}, jordan)).status).toBe(404);
    expect(body(await call("GET", "team/trusted-networks", {}, jordan)).networks).toEqual([]);
    expect(log("team.network.removed")).toEqual([`${OFFICE_NET} (Head office)`]);
  });
});

describe("GAP-064: at sign-in, a trusted network exempts only that company's own members", () => {
  it("never blocked, but only for the company's members: not another company's, not an unknown address, not platform staff", async () => {
    await trustOffice(); await blockAddress(OFFICE);
    await person("priya@acme.example", "Priya Nair", ACME);
    await person("gus@globex.example", "Gus Lee", GLOBEX);
    const staff = await person("sam@platform.example", "Sam Rivera", ACME, "employee"); dir.staff.set(staff, "super");
    const ok = await tryFrom(OFFICE, "priya@acme.example");
    expect(ok.status).toBe(200); expect(body(ok).step).toBe("enroll"); expect(ok.cookies ?? []).toEqual([]); // two-step verification still applies (here: set up at first sign-in)
    expect((await tryFrom(OFFICE, "gus@globex.example")).status).toBe(403);
    expect((await tryFrom(OFFICE, "nobody@acme.example")).status).toBe(403);
    expect((await tryFrom(OFFICE, "sam@platform.example")).status).toBe(403);
    expect((await tryFrom("203.0.114.40", "priya@acme.example")).status).toBe(200); // another address was never blocked
    await blockAddress("203.0.114.40"); expect((await tryFrom("203.0.114.40", "priya@acme.example")).status).toBe(403); // outside the /24
  });

  it("the account still locks after its failed attempts, and the member's failures never block the office", async () => {
    await trustOffice(); await person("priya@acme.example", "Priya Nair", ACME);
    const tries: number[] = []; for (let i = 0; i < 12; i++) tries.push((await tryFrom(OFFICE, "priya@acme.example", "wrong-password-here")).status);
    expect(tries.slice(0, 4)).toEqual([401, 401, 401, 401]); expect(tries.slice(5)).toEqual(Array(7).fill(423)); // standard: 5 attempts lock it
    expect(store.auditLog.some((x) => x.action === "auth.ip.blocked")).toBe(false);
    await person("gus@globex.example", "Gus Lee", GLOBEX);
    expect((await tryFrom(OFFICE, "gus@globex.example", "wrong-password-here")).status).toBe(428); // another company's person: the challenge applies
  });

  it("no challenge step for the company's members on a trusted hosting address; everyone else still gets it", async () => {
    const { jordan, casey } = await trustOffice();
    await call("POST", "team/trusted-networks", { net: "192.0.2.0/24", label: "Cloud desktop" }, jordan);
    await call("POST", `team/approvals/${await pendingId(casey)}/approve`, { reason: "Our cloud desktops" }, casey);
    await person("priya@acme.example", "Priya Nair", ACME); await person("gus@globex.example", "Gus Lee", GLOBEX);
    expect((await tryFrom(HOSTING, "priya@acme.example")).status).toBe(200);
    expect((await tryFrom(HOSTING, "gus@globex.example")).status).toBe(428);
    expect((await tryFrom(HOSTING, "nobody@acme.example")).status).toBe(428);
  });

  it("removing the network, suspending the company, or the person leaving it ends the exemption at once", async () => {
    const { jordan } = await trustOffice(); await blockAddress(OFFICE);
    const priya = await person("priya@acme.example", "Priya Nair", ACME);
    expect((await tryFrom(OFFICE, "priya@acme.example")).status).toBe(200);
    dir.companies.get(ACME)!.status = "Suspended"; expect((await tryFrom(OFFICE, "priya@acme.example")).status).toBe(403);
    dir.companies.get(ACME)!.status = "Active"; dir.memberships.find((m) => m.userId === priya)!.status = "Removed";
    expect((await tryFrom(OFFICE, "priya@acme.example")).status).toBe(403);
    dir.memberships.find((m) => m.userId === priya)!.status = "Active"; expect((await tryFrom(OFFICE, "priya@acme.example")).status).toBe(200);
    const id = (body(await call("GET", "team/trusted-networks", {}, jordan)).networks as { id: string }[])[0].id;
    await call("DELETE", `team/trusted-networks/${id}`, {}, jordan);
    expect((await tryFrom(OFFICE, "priya@acme.example")).status).toBe(403);
  });

  it("the old platform-wide key trusts nobody any more", async () => {
    await person("priya@acme.example", "Priya Nair", ACME); await blockAddress(OFFICE);
    await store.kvSet("settings", "trusted", [OFFICE, OFFICE_NET]);
    expect((await tryFrom(OFFICE, "priya@acme.example")).status).toBe(403);
  });
});

describe("GAP-064: the shared rules (lib/trustedNets.ts)", () => {
  it("one exact address or one /24, written without leading zeros; an office name of 3 to 60 plain characters; at most 20", () => {
    for (const ok of ["203.0.113.7", "203.0.113.0/24", "0.0.0.1", "255.255.255.255"]) expect(validNet(ok)).toBe(true);
    for (const bad of ["203.0.113.5/24", "203.0.113.0/16", "203.0.113.0/25", "203.0.113.256", "203.0.113.07", "203.0.113", "2001:db8::1", " ", ""]) expect(validNet(bad)).toBe(false);
    expect(netCovers(OFFICE_NET, OFFICE)).toBe(true); expect(netCovers(OFFICE_NET, "203.0.114.40")).toBe(false);
    expect(netCovers("203.0.113.4", "203.0.113.40")).toBe(false); expect(netCovers("203.0.113.40", "203.0.113.40")).toBe(true);
    expect(trustedNetBlock(OFFICE_NET, "Head office", [])).toBeNull();
    expect(trustedNetBlock(OFFICE_NET, "x".repeat(61), [])).toMatch(/60 characters/);
    expect(trustedNetBlock(OFFICE_NET, "Head\noffice", [])).toMatch(/control characters/);
    expect(trustedNetBlock(OFFICE_NET, "Head office", [OFFICE_NET])).toBe("That network is already listed.");
    expect(trustedNetBlock(OFFICE_NET, "Head office", Array.from({ length: 20 }, (_, i) => `198.51.100.${i}`))).toMatch(/at most 20/);
  });
});
