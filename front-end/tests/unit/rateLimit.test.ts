import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, RATE, RATE_LIMITED, RESPONSE_HEADERS, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* The general request rate limit (src/server/core.ts overLimit, migration 0019 rate_hit): per session when signed in, per network address
   otherwise, in a one-minute window, writes lower than reads; some routes are not counted. Synthetic people and addresses only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
beforeEach(() => {
  clock = 1_800_000_000_000; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, ip = "198.51.100.7"): Promise<Res> => handle(d, {
  method, path: path.split("/").filter(Boolean), body, ip, cookies: cookie ? { [COOKIE]: cookie } : {},
  headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } } as Req);
async function member(email: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, "admin");
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(auth.secretOf(email)!, clock) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}

describe("general request rate limit", () => {
  it("limits a session's writes per minute with 429 and Retry-After, and starts again in the next window", async () => {
    const jordan = await member("jordan@acme.example", "Jordan Avery");
    let last: Res | undefined;
    for (let i = 0; i < RATE.WRITES; i++) { last = await call("POST", "ws/risks", { title: `Risk ${i}`, score: 4 }, jordan); expect(last.status).not.toBe(429); }
    const over = await call("POST", "ws/risks", { title: "One too many", score: 4 }, jordan);
    expect(over).toMatchObject({ status: 429, body: { error: RATE_LIMITED }, headers: { "retry-after": "60" } });
    expect(RESPONSE_HEADERS.has("retry-after")).toBe(true); // passed on by pages/api
    expect((await call("GET", "ws/data/issues", {}, jordan)).status).toBe(200); // reads are counted apart
    clock += RATE.WINDOW_MS;
    expect((await call("POST", "ws/risks", { title: "Next minute", score: 4 }, jordan)).status).not.toBe(429);
  });
  it("counts each session on its own, so people behind one company address are not limited together", async () => {
    const jordan = await member("jordan@acme.example", "Jordan Avery"); const casey = await member("casey@acme.example", "Casey Morgan");
    for (let i = 0; i < RATE.READS; i++) await call("GET", "ws/data/issues", {}, jordan);
    expect((await call("GET", "ws/data/issues", {}, jordan)).status).toBe(429);
    expect((await call("GET", "ws/data/issues", {}, casey)).status).toBe(200); // same address, another session
  });
  it("limits requests without a session by network address, and does not count the readiness check or CSP reports", async () => {
    for (let i = 0; i < RATE.ANON_READS; i++) await call("GET", "auth/session", {}, undefined, "203.0.113.5");
    expect((await call("GET", "auth/session", {}, undefined, "203.0.113.5")).status).toBe(429);
    expect((await call("GET", "auth/session", {}, undefined, "203.0.113.6")).status).not.toBe(429); // another address
    for (let i = 0; i < RATE.ANON_READS + 5; i++) expect((await call("GET", "system/ready", {}, undefined, "203.0.113.5")).status).not.toBe(429);
    expect((await call("GET", "system/jobs", {}, undefined, "203.0.113.5")).status).toBe(429); // BP-011: the scheduler's health is counted
    const csp = { method: "POST", path: ["csp-report"], body: {}, ip: "203.0.113.5", cookies: {}, headers: { "content-type": "application/csp-report" }, raw: undefined } as Req;
    for (let i = 0; i < RATE.ANON_WRITES + 5; i++) expect((await handle(d, csp)).status).toBe(204);
  });
  it("never takes the service down: a failing counter lets the request through", async () => {
    store.hit = async () => { throw new Error("counter unavailable"); };
    expect((await call("GET", "auth/session", {}, undefined, "203.0.113.7")).status).not.toBe(429);
  });
});
