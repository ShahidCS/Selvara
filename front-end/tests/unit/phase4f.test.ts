import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, queryOf, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { ASSIGNABLE_ROLES, isAssignableRole } from "@/lib/rules";
import { landingPath } from "@/lib/rbac";

/* Phase 4f (ROLE_JOURNEYS_REVIEW.md section 1.1 items 12, 13 and 15): the breadcrumb root is the role's own start page, a Member works only
   on the questionnaires they wrote, edited or were given, and the Vendor contact is no longer a role a company admin grants. Through
   `handle`, against the in-memory stand-ins. Synthetic people and companies only. */
const ORIGIN = "https://app.example.test";
const T0 = Date.UTC(2027, 0, 15, 9, 7);
let clock = T0; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = T0; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, query: queryOf(undefined),
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
}
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
type Who = { id: string; email: string; name: string; cookie: string };
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role); await dir.touchMember(ACME, id, clock);
  return { id, email, name: person, cookie: await signIn(email) };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const err = (r: Res) => (r.body as { error?: string })?.error;
const body = <T,>(r: Res) => r.body as T;
const qs = async (who: Who) => body<{ questionnaires: { qid: string; assignees?: { name: string }[] }[] }>(await call("GET", "ws/data/questionnaires", {}, who.cookie)).questionnaires.map((x) => x.qid);

describe("phase 4f: questionnaires for Members", () => {
  it("a Member sees and works on only the questionnaires they wrote, edited or were given; an admin assigns them", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const mia = await member("mia@acme.example", "employee", "Mia Lane");
    const noor = await member("noor@acme.example", "employee", "Noor Diaz");
    const q1 = body<{ qid: string }>(await call("POST", "ws/questionnaires", { name: "Prospect security review", total: 5, questions: ["Q one?", "Q two?", "Q three?", "Q four?", "Q five?"] }, jordan.cookie)).qid;
    const q2 = body<{ qid: string }>(await call("POST", "ws/questionnaires", { name: "Mia's own", total: 3 }, mia.cookie)).qid;
    expect(await qs(jordan)).toEqual(expect.arrayContaining([q1, q2]));
    expect(await qs(mia)).toEqual([q2]);
    expect(await qs(noor)).toEqual([]);
    // deny by default: work on one not given to them answers as a missing record
    expect((await call("POST", `ws/questionnaires/${q1}/advance`, {}, noor.cookie)).status).toBe(404);
    // only admins and owners assign, and only to members who work on questionnaires
    expect((await call("POST", `ws/questionnaires/${q1}/assign`, { ids: [noor.id] }, mia.cookie)).status).toBe(403);
    const aud = await member("ann@auditfirm.example", "auditor", "Ann Kerr");
    expect(err(await call("POST", `ws/questionnaires/${q1}/assign`, { ids: [aud.id] }, jordan.cookie))).toMatch(/Only admins, owners and members/);
    expect(err(await call("POST", `ws/questionnaires/${q1}/assign`, { ids: ["nobody"] }, jordan.cookie))).toMatch(/active members/);
    const a = await call("POST", `ws/questionnaires/${q1}/assign`, { ids: [noor.id] }, jordan.cookie);
    expect(a.status).toBe(200); expect(body<{ assignees: string[] }>(a).assignees).toEqual(["Noor Diaz"]);
    expect(log("questionnaire.assigned")).toHaveLength(1);
    expect(await qs(noor)).toEqual([q1]);
    expect((await call("POST", `ws/questionnaires/${q1}/advance`, {}, noor.cookie)).status).toBe(200);
    // an editor keeps it after the assignment is taken away
    expect((await call("POST", `ws/questionnaires/${q1}/assign`, { ids: [] }, jordan.cookie)).status).toBe(200);
    expect(await qs(noor)).toEqual([q1]);
  });
  it("a change of the list says what it started from; somebody on it who cannot work on questionnaires now stays until taken off", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery"); const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    const mia = await member("mia@acme.example", "employee", "Mia Lane"), noor = await member("noor@acme.example", "employee", "Noor Diaz"), vic = await member("vic@acme.example", "employee", "Vic Stone");
    const id = body<{ qid: string }>(await call("POST", "ws/questionnaires", { name: "Prospect security review", total: 5 }, jordan.cookie)).qid;
    const set = (ids: string[], was: string[] | undefined, who = jordan) => call("POST", `ws/questionnaires/${id}/assign`, { ids, ...(was ? { was } : {}) }, who.cookie);
    const on = async () => body<{ questionnaires: { qid: string; assignees?: { name: string }[] }[] }>(await call("GET", "ws/data/questionnaires", {}, jordan.cookie)).questionnaires.find((x) => x.qid === id)!.assignees?.map((x) => x.name);
    expect((await set([mia.id], [])).status).toBe(200);
    expect((await set([noor.id, mia.id], [mia.id], casey)).status).toBe(200);
    const late = await set([mia.id, vic.id], [mia.id]); expect(late.status).toBe(409); expect(err(late)).toMatch(/changed since you opened it/);
    expect(await on()).toEqual(["Noor Diaz", "Mia Lane"]); expect(log("questionnaire.assigned")).toHaveLength(2);
    expect((await set([mia.id, noor.id, vic.id], [mia.id, noor.id])).status).toBe(200); // the order does not matter
    // suspended, or moved to a role without questionnaires: stays on the list, and is not put on another one
    expect((await call("POST", `ws/members/${mia.id}/suspend`, { reason: "On leave until the spring" }, jordan.cookie)).status).toBe(200); dir.memberships.find((m) => m.userId === noor.id)!.role = "viewer";
    expect(body<{ assignees: string[] }>(await set([mia.id, noor.id, casey.id], [mia.id, noor.id, vic.id])).assignees).toEqual(["Mia Lane", "Noor Diaz", "Casey Morgan"]);
    expect((await set([noor.id, casey.id], [mia.id, noor.id, casey.id])).status).toBe(200); expect(await on()).toEqual(["Noor Diaz", "Casey Morgan"]);
    expect(err(await set([mia.id, noor.id, casey.id], [noor.id, casey.id]))).toMatch(/active members/);
    expect((await set([casey.id], [noor.id, casey.id])).status).toBe(200); expect(err(await set([noor.id], [casey.id]))).toMatch(/Only admins, owners and members/);
    expect(err(await set(Array.from({ length: 51 }, (_, n) => `m-${n}`), [casey.id]))).toMatch(/at most 50 people/); expect(await on()).toEqual(["Casey Morgan"]);
  });
});

describe("phase 4f: roles and landing", () => {
  it("the Vendor contact is no longer granted by a company admin", async () => {
    expect(ASSIGNABLE_ROLES).not.toContain("vendor"); expect(isAssignableRole("vendor")).toBe(false);
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const r = await call("POST", "team/invitations", { email: "vic@vendor.example", role: "vendor" }, jordan.cookie);
    expect(r.status).toBe(400); expect(err(r)).toMatch(/valid role/);
  });
  it("the breadcrumb root is each role's own start page", () => {
    expect(landingPath("billing", "ws", true)).toBe("/ws/billingws");
    expect(landingPath("employee", "ws", true)).toBe("/ws/work");
    expect(landingPath("admin", "ws", true)).toBe("/ws/overview");
  });
});
