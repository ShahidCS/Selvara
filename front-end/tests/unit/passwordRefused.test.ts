import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiError, AuthWeakPasswordError } from "@supabase/supabase-js";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { compose, type MailMessage } from "@/server/mail";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { TOO_LONG_BYTES_MSG } from "@/lib/credentials";
import { PASSWORD_BREACHED_MSG, PASSWORD_REFUSED_MSG, PasswordRefused, passwordRefusal, passwordRefusedMessage } from "@/server/errors";

/* GAP-075 (owner's decision: the breached-password check is Supabase Auth's leaked-password protection). Supabase refuses such a password when
   the server sets it, with the reason "pwned"; these tests check that Selvara answers that refusal instead of failing with a 500, on every path
   that sets a password, and that the join paths keep their one answer. The in-memory stand-in refuses the passwords a test lists in
   `auth.breached`, as Supabase would with the protection on. Synthetic people, example domains and made-up passwords only. */

describe("GAP-075: Supabase's weak-password refusal", () => {
  it("becomes a PasswordRefused carrying only Supabase's reasons", () => {
    const e = passwordRefusal(new AuthWeakPasswordError("Password is known to be weak and easy to guess", 422, ["pwned"]));
    expect(e).toBeInstanceOf(PasswordRefused); expect(e!.breached).toBe(true); expect(passwordRefusedMessage(e!)).toBe(PASSWORD_BREACHED_MSG);
    const other = passwordRefusal(new AuthWeakPasswordError("Password should contain at least one character of each", 422, ["characters"]));
    expect(other!.breached).toBe(false); expect(passwordRefusedMessage(other!)).toBe(PASSWORD_REFUSED_MSG);
    // the raw API shape, without the class: code and reasons
    expect(passwordRefusal({ code: "weak_password", reasons: ["pwned", 7, "x".repeat(50)] })!.reasons).toEqual(["pwned", "x".repeat(20)]);
  });
  it("is not confused with any other error", () => {
    expect(passwordRefusal(new AuthApiError("Password cannot be longer than 72 characters", 400, "validation_failed"))).toBeNull();
    expect(passwordRefusal(new AuthApiError("A user with this email address has already been registered", 422, "email_exists"))).toBeNull();
    for (const x of [null, undefined, "weak_password", new Error("weak_password")]) expect(passwordRefusal(x)).toBeNull();
  });
});

const ORIGIN = "https://app.example.test";
const PW = "Lantern-orbit-Quince-71"; const NEW = "Copper-harbour-Violet-58";
const BREACHED = "Harbour-lantern-Plum-93"; // passes Selvara's own checks; the stand-in plays Supabase finding it in breach data
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const outbox: MailMessage[] = [];
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clock = 1_800_000_000_000; outbox.length = 0; used.clear();
  auth = new MemoryAuth(() => clock); auth.breached.add(BREACHED);
  store = new MemoryStore(() => clock); dir = new MemoryDirectory(store); const plat = new MemoryPlatform(store, dir);
  ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock,
    mail: { provider: "resend", from: "Selvara <no-reply@mail.example.test>", send: async (m) => { outbox.push(m); } } };
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => { warn.mockRestore(); });
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string, ip = "198.51.100.7"): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip, cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" } };
  return handle(d, r);
}
const cookieOf = (res: Res) => res.cookies?.[0]?.match(new RegExp(`${COOKIE}=([^;]*)`))?.[1] || "";
const used = new Map<string, number>();
async function code(email: string): Promise<string> { // the next unused authenticator code
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
async function account(email: string, role = "employee", person = "Alex Kim") {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  expect(v.status).toBe(200);
  return { id, cookie: cookieOf(v) };
}
const signsIn = async (email: string, password: string) => (await call("POST", "auth/sign-in", { email, password }, undefined, "198.51.100.40")).status === 200;
const events = () => warn.mock.calls.map((c) => String(c[0]));
const mailTo = (to: string) => outbox.filter((m) => m.to === to);
const join = (email: string, password: string, company = "acme-eu", ip = "203.0.113.20") =>
  call("POST", "auth/join-requests", { name: "John Doe", email, password, company }, undefined, ip);

describe("GAP-075: a request to join with a breached password", () => {
  it("answers the same 202, creates nothing, and tells the person by email", async () => {
    const res = await join("john.doe@acme.example", BREACHED);
    expect(res).toEqual({ status: 202 });
    expect(await store.profileByEmail("john.doe@acme.example")).toBeNull();
    expect(auth.users.size).toBe(0);
    const [m] = mailTo("john.doe@acme.example");
    expect(m.subject).toBe("Your request to join Acme Test Co was not sent");
    expect(m.text).toContain("appeared in a data breach"); expect(m.text).not.toContain(BREACHED); expect(m.html).not.toContain(BREACHED);
    expect(store.auditLog.some((e) => e.action === "email.sent" && e.target.startsWith("password-refused to "))).toBe(true);
    const ev = events().find((l) => l.includes('"auth.password.breached"'))!;
    expect(ev).toContain('"route":"POST auth/join-requests"'); expect(ev).not.toContain("john.doe"); expect(ev).not.toContain(BREACHED);
    // asked again with another password: the request goes to the admins
    expect(await join("john.doe@acme.example", NEW, "acme-eu", "203.0.113.21")).toEqual({ status: 202 });
    expect((await store.profileByEmail("john.doe@acme.example"))?.status).toBe("Pending");
  });
  it("gives a wrong company code the very same answer, so codes cannot be probed with a breached password", async () => {
    const known = await join("jane.roe@acme.example", BREACHED);
    const unknown = await join("jane.roe@acme.example", BREACHED, "no-such-co", "203.0.113.22");
    expect(unknown).toEqual(known);
    expect(mailTo("jane.roe@acme.example")).toHaveLength(1); // only the real company's refusal, which only the address's owner reads
  });
  it("leaves a rejected account rejected, with its password unchanged", async () => {
    const id = await auth.createUser("sam.lee@acme.example", PW, "Sam Lee"); await auth.confirmUser(id);
    await store.insertProfile({ id, email: "sam.lee@acme.example", person: "Sam Lee", status: "Rejected", requestedAt: clock });
    const hash = auth.users.get(id)!.hash;
    expect(await join("sam.lee@acme.example", BREACHED)).toEqual({ status: 202 });
    expect((await store.profileByEmail("sam.lee@acme.example"))?.status).toBe("Rejected");
    expect(auth.users.get(id)!.hash).toBe(hash); // a rejected account cannot sign in, so the stored hash is what shows the password was kept
    expect(mailTo("sam.lee@acme.example")).toHaveLength(1);
  });
});

describe("GAP-075: an invitation accepted with a breached password", () => {
  it("answers 202, keeps the invitation open, and tells the invited address", async () => {
    const jordan = await account("jordan@acme.example", "admin", "Jordan Avery");
    expect((await call("POST", "team/invitations", { email: "rae.fox@acme.example", role: "analyst" }, jordan.cookie)).status).toBe(200);
    const token = outbox.at(-1)!.text.match(/#invite=([A-Za-z0-9_-]+)/)![1];
    const body = { name: "Rae Fox", email: "rae.fox@acme.example", invite: token };
    expect(await call("POST", "auth/join-requests", { ...body, password: BREACHED }, undefined, "203.0.113.30")).toEqual({ status: 202 });
    expect(await store.profileByEmail("rae.fox@acme.example")).toBeNull();
    const m = outbox.at(-1)!;
    expect([m.to, m.subject]).toEqual(["rae.fox@acme.example", "Your invitation to Acme Test Co is still open"]);
    expect(m.text).toContain("appeared in a data breach"); expect(m.text).not.toContain(BREACHED); expect(m.text).not.toContain(token);
    expect(((await call("GET", "team/invitations", {}, jordan.cookie)).body as { status: string }[])[0].status).not.toBe("Accepted");
    // the same link with another password
    expect(await call("POST", "auth/join-requests", { ...body, password: NEW }, undefined, "203.0.113.31")).toEqual({ status: 202 });
    expect((await store.profileByEmail("rae.fox@acme.example"))?.status).toBe("Active");
  });
});

describe("GAP-075: a reset or a change with a breached password", () => {
  it("reset: says why (400), keeps the link usable and the sessions open; another password then works", async () => {
    const a = await account("alex.kim@acme.example");
    expect((await call("POST", "auth/password/reset-request", { email: "alex.kim@acme.example" })).status).toBe(202);
    const token = auth.outbox.at(-1)!.token;
    const refused = await call("POST", "auth/password/reset", { token, code: await code("alex.kim@acme.example"), password: BREACHED });
    expect(refused).toEqual({ status: 400, body: { error: PASSWORD_BREACHED_MSG } });
    expect((await call("GET", `auth/password/reset/${token}`)).body).toEqual({ valid: true });
    expect((await call("GET", "auth/session", {}, a.cookie)).status).toBe(200);
    expect(store.auditLog.some((e) => e.action === "auth.password.reset")).toBe(false);
    expect(events().find((l) => l.includes('"auth.password.breached"'))).toContain(`"userId":"${a.id}"`);
    expect((await call("POST", "auth/password/reset", { token, code: await code("alex.kim@acme.example"), password: NEW })).status).toBe(204);
    expect(await signsIn("alex.kim@acme.example", NEW)).toBe(true);
  });
  it("change: says why (400) and changes nothing", async () => {
    const a = await account("alex.kim@acme.example");
    const res = await call("POST", "me/password", { current: PW, next: BREACHED }, a.cookie);
    expect(res).toEqual({ status: 400, body: { error: PASSWORD_BREACHED_MSG } });
    expect(await signsIn("alex.kim@acme.example", PW)).toBe(true);
    expect(store.auditLog.some((e) => e.action === "auth.password.changed")).toBe(false);
    expect((await call("POST", "me/password", { current: PW, next: NEW }, a.cookie)).status).toBe(204);
  });
  it("a password over 72 bytes is refused by Selvara first, so Supabase never sees it (no 500)", async () => {
    const a = await account("alex.kim@acme.example");
    const long = "雪山湖森林風鳥花月星海雲雨光影竹松梅桜川谷岩峰道灯"; // 25 characters, 75 bytes
    expect(await call("POST", "me/password", { current: PW, next: long }, a.cookie)).toEqual({ status: 400, body: { error: TOO_LONG_BYTES_MSG } });
    expect(await join("kim.park@acme.example", long)).toEqual({ status: 400, body: { error: TOO_LONG_BYTES_MSG } });
  });
});

describe("GAP-075: the email", () => {
  it("has no link and never the password; the other reasons get the general wording", () => {
    const m = compose("john.doe@acme.example", { t: "password-refused", via: "join", company: "Acme <Test> Co", breached: false });
    expect(m.subject).toBe("Your request to join Acme <Test> Co was not sent");
    expect(m.text).toContain("The sign-in service didn't accept the password you chose.");
    expect(m.html).toContain("Acme &lt;Test&gt; Co"); expect(m.html).not.toContain("<a ");
  });
});
