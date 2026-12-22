import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { credentialVerdicts, passwordVerdict, totpVerdict, type StorageRow } from "@/lib/credentialStorage";
import { testAuthenticator } from "./passkeyHelper";

/* Gap G5 (ADR-006 VC-31 and VC-32; migration 0045): the measured credential storage and its verdicts. Synthetic accounts only. */
const ORIGIN = "https://app.example.test"; const RP = "app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let plat: MemoryPlatform;
beforeEach(() => {
  clock = 1_800_000_000_000;
  auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); plat = new MemoryPlatform(store, dir);
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: RP }, secret: "x".repeat(40), now: () => clock };
});
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => handle(d, { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7",
  cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } } as Req);
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
async function staff(email: string, role: "super") {
  const id = await auth.createUser(email, PW, "Staff Person"); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person: "Staff Person", status: "Active", requestedAt: clock }); dir.staff.set(id, role);
  const key = await testAuthenticator(RP, ORIGIN);
  const st = (await call("POST", "auth/sign-in", { email, password: PW })).body as { ticket: string; challenge: string };
  const res = await call("POST", "auth/sign-in/passkey", { ticket: st.ticket, register: key.register(st.challenge) }); expect(res.status).toBe(200);
  return { id, cookie: cookieOf(res) };
}
const row = (kind: string, shape: string, n: number): StorageRow => ({ kind, shape, n });

describe("VC-31, password hashing", () => {
  it("bcrypt at cost 10 or more meets the ASVS 2.4.4 minimum; lower does not", () => {
    expect(passwordVerdict([row("password", "bcrypt-10", 40)])).toMatchObject({ status: "met" });
    expect(passwordVerdict([row("password", "bcrypt-10", 40)]).text).toMatch(/bcrypt cost 10: 40/);
    expect(passwordVerdict([row("password", "bcrypt-12", 3), row("password", "argon2id", 1)]).status).toBe("met");
    expect(passwordVerdict([row("password", "bcrypt-10", 4), row("password", "bcrypt-08", 1)])).toMatchObject({ status: "not-met" });
  });
  it("unreadable, empty or unrecognised is not known, never met", () => {
    expect(passwordVerdict([row("password", "unreadable", 0)]).status).toBe("unknown");
    expect(passwordVerdict([]).status).toBe("unknown");
    expect(passwordVerdict([row("password", "bcrypt-10", 2), row("password", "other", 1)]).status).toBe("unknown");
  });
});

describe("VC-32, authenticator app secrets", () => {
  it("all encrypted is met; any plain secret is not, and names the fallback", () => {
    expect(totpVerdict([row("totp", "encrypted", 7)]).status).toBe("met");
    const v = totpVerdict([row("totp", "encrypted", 5), row("totp", "plain", 2)]);
    expect(v.status).toBe("not-met"); expect(v.text).toMatch(/2 of 7/); expect(v.text).toMatch(/AG-14/);
  });
  it("unreadable, none enrolled or unrecognised is not known", () => {
    expect(totpVerdict([row("totp", "unreadable", 0)]).status).toBe("unknown");
    expect(totpVerdict([]).status).toBe("unknown");
    expect(totpVerdict([row("totp", "encrypted", 1), row("totp", "unrecognised", 1)]).status).toBe("unknown");
  });
});

describe("the route", () => {
  it("platform super admins only; counts and verdicts, nothing secret", async () => {
    plat.credentialRows = [row("password", "bcrypt-10", 12), row("totp", "encrypted", 9)];
    const { id, cookie: sup } = await staff("ops@selvara.example", "super");
    const res = await call("GET", "admin/security/credential-storage", {}, sup); expect(res.status).toBe(200);
    const b = res.body as { rows: StorageRow[]; verdicts: { id: string; status: string }[] };
    expect(b.verdicts.map((x) => [x.id, x.status])).toEqual([["VC-31", "met"], ["VC-32", "met"]]);
    expect(b.verdicts).toEqual(credentialVerdicts(plat.credentialRows));
    dir.staff.set(id, "support"); // platform support reads no credential storage
    expect((await call("GET", "admin/security/credential-storage", {}, sup)).status).toBe(403);
    expect((await call("GET", "admin/security/credential-storage")).status).toBe(401);
  });
});
