import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { giveFile } from "./evidenceFixtures";

/* WS7 (phase 2): the company's default time zone (company admins only, audited with before and after) and each person's own (a valid IANA
   zone), returned with the session; new events keep their UTC instant. Through `handle`, against the in-memory stand-ins. Synthetic people. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = ""; let GLOBEX = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Northwind Payments"); GLOBEX = dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7",
  cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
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
const session = async (cookie: string) => (await call("GET", "auth/session", {}, cookie)).body as { timeZone: { user: string | null; company: string | null } };
const log = (action: string) => store.auditLog.filter((x) => x.action === action);

describe("company default time zone", () => {
  it("only a company admin sets it; audited with before and after; every member gets it with the session; another company does not", async () => {
    const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
    const owen = await member("owen@northwind.example", "owner", "Owen Hart");
    const cam = await member("cam@globex.example", "admin", "Cam Ortiz", GLOBEX);
    expect((await call("POST", "ws/time-zone", { timeZone: "Asia/Karachi" }, owen.cookie)).status).toBe(403);
    expect((await call("POST", "ws/time-zone", { timeZone: "Mars/Olympus_Mons" }, jordan.cookie)).status).toBe(400);
    expect((await call("POST", "ws/time-zone", { timeZone: "Asia/Karachi;drop" }, jordan.cookie)).status).toBe(400);
    expect((await call("POST", "ws/time-zone", { timeZone: 42 }, jordan.cookie)).status).toBe(400);
    expect(log("team.time_zone.changed")).toHaveLength(0);
    const r = await call("POST", "ws/time-zone", { timeZone: "Asia/Karachi" }, jordan.cookie);
    expect(r.body).toEqual({ timeZone: "Asia/Karachi", before: null });
    expect(log("team.time_zone.changed")[0]).toMatchObject({ actor: "Jordan Avery", tenantId: ACME, target: "each person's browser → Asia/Karachi", changes: { timeZone: { from: null, to: "Asia/Karachi" } } });
    expect((await session(owen.cookie)).timeZone).toEqual({ user: null, company: "Asia/Karachi" });
    expect((await call("GET", "ws/time-zone", {}, owen.cookie)).body).toEqual({ timeZone: "Asia/Karachi" });
    expect((await session(cam.cookie)).timeZone).toEqual({ user: null, company: null });
    await call("POST", "ws/time-zone", { timeZone: "Asia/Karachi" }, jordan.cookie); expect(log("team.time_zone.changed")).toHaveLength(1); // no change, no entry
    expect((await call("POST", "ws/time-zone", { timeZone: null }, jordan.cookie)).body).toEqual({ timeZone: null, before: "Asia/Karachi" });
    expect(log("team.time_zone.changed")[1].changes).toEqual({ timeZone: { from: "Asia/Karachi", to: null } });
  });
});

describe("a person's own time zone", () => {
  it("is a valid IANA zone kept with the person, audited with before and after, and wins over the company's default", async () => {
    const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
    const priya = await member("priya@northwind.example", "employee", "Priya Nair");
    await call("POST", "ws/time-zone", { timeZone: "Asia/Karachi" }, jordan.cookie);
    expect((await call("PUT", "me/time-zone", { timeZone: "Not/AZone" }, priya.cookie)).status).toBe(400);
    expect((await call("PUT", "me/time-zone", { timeZone: "Europe/London" }, priya.cookie)).body).toEqual({ timeZone: "Europe/London" });
    expect((await session(priya.cookie)).timeZone).toEqual({ user: "Europe/London", company: "Asia/Karachi" });
    expect((await session(jordan.cookie)).timeZone).toEqual({ user: null, company: "Asia/Karachi" });
    expect(log("account.time_zone.changed")[0]).toMatchObject({ actor: "Priya Nair", tenantId: ACME, changes: { timeZone: { from: null, to: "Europe/London" } } });
    expect((await call("GET", "me/time-zone", {}, priya.cookie)).body).toEqual({ timeZone: "Europe/London" });
    expect((await call("PUT", "me/time-zone", { timeZone: null }, priya.cookie)).body).toEqual({ timeZone: null });
    expect((await session(priya.cookie)).timeZone.user).toBeNull();
    expect((await call("PUT", "me/time-zone", { timeZone: "Europe/London" })).status).toBe(401);
  });
});

describe("new events keep their UTC instant", () => {
  it("evidence and its review store the instant the server saw", async () => {
    const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
    const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
    const ev = ((await call("POST", "ws/evidence", { name: "Board minutes Q3", type: "Report" }, jordan.cookie)).body as { id: string }).id;
    const iso = new Date(clock).toISOString();
    const e = ((await call("GET", "ws/data/evidence", {}, jordan.cookie)).body as { evidence: { id: string; updated: string; history: { at: string }[]; _stamps: { createdAt: string } }[] }).evidence.find((x) => x.id === ev)!;
    expect(e.updated).toBe(iso); expect(e.history[0].at).toBe(iso); expect(e._stamps.createdAt).toBe(iso);
    clock += 10 * 60_000;
    giveFile(d.ws, ev);
    expect((await call("POST", `ws/evidence/${ev}/review`, { decision: "Accepted" }, casey.cookie)).status).toBe(200);
    const after = ((await call("GET", "ws/data/evidence", {}, jordan.cookie)).body as { evidence: { id: string; review: { at: string } }[] }).evidence.find((x) => x.id === ev)!;
    expect(after.review.at).toBe(new Date(clock).toISOString());
  });
});
