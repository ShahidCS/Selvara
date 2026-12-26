import { pwState } from "@/features/auth/authLogic";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { SupabaseStore } from "@/server/supabase";
import type { Deps } from "@/server/types";
import type { MailMessage } from "@/server/mail";
import { AUTH_RULES, PWD_RULES } from "@/features/platformsecurity/PlatformSecurity";
import { totpAt } from "@/lib/totp";

/* BP-030: a member is told, by email and in the app, when their account signs in from a browser and system it has not used before. Compared
   with the kept session history only; not on the first sign-in, and once per device. Synthetic people only. */
const PW = "Lantern-orbit-Quince-71"; const EMAIL = "alex@acme.example.test";
const CHROME = "Mozilla/5.0 (Windows NT 10.0) Chrome/140", FIREFOX = "Mozilla/5.0 (X11; Linux x86_64) Firefox/141.0 secret-build-77";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let ID = ""; let sent: MailMessage[] = [];
beforeEach(async () => {
  clock = 1_800_000_000_000; sent = []; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); const dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: "https://app.example.test", rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    mail: { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { sent.push(m); } } };
  const acme = dir.addCompany("acme-eu", "Acme Test Co"); ID = await auth.createUser(EMAIL, PW, "Alex Kim"); await auth.confirmUser(ID);
  await store.insertProfile({ id: ID, email: EMAIL, person: "Alex Kim", status: "Active", requestedAt: clock }); dir.addMember(acme, ID, "employee");
});
const call = (path: string, body: Record<string, unknown>, ua: string): Promise<Res> => handle(d, { method: "POST", path: path.split("/"), body, ip: "198.51.100.7", cookies: {}, headers: { origin: "https://app.example.test", "content-type": "application/json", "user-agent": ua } } as Req);
async function signIn(ua: string) {
  clock += 60_000; const st = await call("auth/sign-in", { email: EMAIL, password: PW }, ua);
  const v = await call("auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await totpAt(auth.secretOf(EMAIL)!, clock) }, ua);
  expect(v.status).toBe(200); expect(v.cookies![0]).toContain(COOKIE); return v;
}
const alerts = () => store.notices.filter((n) => n.userId === ID && /has not used before/.test(n.text));
const mails = () => sent.filter((m) => /New sign-in/.test(m.subject));

describe("BP-030: a sign-in from a new browser or device", () => {
  it("tells the member once per device, never on the first sign-in, and says what to do", async () => {
    await signIn(CHROME); expect([alerts().length, mails().length]).toEqual([0, 0]); // nothing to compare with
    await signIn(CHROME); expect(alerts()).toHaveLength(0);
    await signIn(FIREFOX); expect([alerts().length, mails().length]).toEqual([1, 1]);
    for (const text of [alerts()[0].text, mails()[0].text]) { expect(text).toContain("Firefox on Linux"); expect(text).toMatch(/sign out the other sessions, change your password and tell your company admin/); expect(text).not.toMatch(/198\.51|secret-build/); }
    expect(mails()[0].to).toBe(EMAIL); expect(store.auditLog.filter((a) => a.action === "auth.new_device").map((a) => a.target)).toEqual(["First sign-in from Firefox on Linux; the person was told"]);
    await signIn(CHROME); await signIn(FIREFOX); expect([alerts().length, mails().length]).toEqual([1, 1]); // both are known now
    expect(JSON.stringify([...store.sessions.values()])).not.toContain("secret-build"); // only the label is kept
  });
  it("an ended session still counts as history, and a failed alert never stops the sign-in", async () => {
    await signIn(CHROME); await signIn(FIREFOX); for (const s of store.sessions.values()) s.revokedAt = clock;
    await signIn(CHROME); expect(alerts()).toHaveLength(1);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    store.deviceHistory = async () => { throw new Error("no answer"); }; await signIn("Mozilla/5.0 (Macintosh; Intel Mac OS X 15) Version/19 Safari/605"); expect(alerts()).toHaveLength(1);
    quiet.mockRestore();
  });
  it("the database lookup asks for this device over the whole kept history, not the newest 50 sessions", async () => {
    const asked: [string, unknown][][] = []; const answer = [[{ id_hash: "a" }], []];
    const db = { from: () => { const q: [string, unknown][] = []; asked.push(q); const b = { select: () => b, eq: (c: string, v: unknown) => { q.push([c, v]); return b; }, limit: async () => ({ data: answer[asked.length - 1], error: null }) }; return b; } };
    const s = Object.create(SupabaseStore.prototype) as SupabaseStore; Object.assign(s, { db });
    expect(await s.deviceHistory("u1", "Firefox on Linux")).toEqual({ any: true, seen: false });
    expect(asked).toEqual([[["user_id", "u1"]], [["user_id", "u1"], ["device", "Firefox on Linux"]]]);
  });
  it("the password checklist does not claim a breached-password check", () => {
    expect(pwState("x", "", {}, false).rules.map((r) => r.label).join(" ")).not.toMatch(/breach/i);
  });
  it("Platform Security claims the new-device alert, and neither the country alert nor the breached-password check", () => {
    const rule = (rules: typeof AUTH_RULES, re: RegExp) => rules.find((r) => re.test(r.text))!;
    expect(rule(AUTH_RULES, /first sign-in from a browser/).planned).toBeUndefined(); expect(rule(AUTH_RULES, /new country/).planned).toBe(true);
    expect(rule(PWD_RULES, /breached-password/)).toMatchObject({ planned: true, text: expect.stringContaining("cannot confirm") });
  });
});
