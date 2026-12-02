import { beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, noticeLink } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import { MemoryPlatStore } from "@/server/platstore";
import { parseCursor } from "@/server/notices";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* Phase 4a: the notification feed behind the bell in production. Only the person's own notices, of the company their session works in (and
   their account notices), newest first and paged; unread state; mark one or all read, never someone else's. Synthetic people only. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore;
let A = ""; let B = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store); plat.ws = ws;
  A = dir.addCompany("northwind", "Northwind Payments"); B = dir.addCompany("globex", "Globex Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock, pstore: new MemoryPlatStore(store) };
});
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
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
async function member(email: string, role: string, person: string, company = A) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  return { id, cookie: await signIn(email) };
}
type Feed = { notices: { id: string; at: string; text: string; path: string | null; read: boolean }[]; unread: number; next: string | null };
const feed = async (cookie: string, before?: string) => (await call("GET", before ? `me/notices/before/${before}` : "me/notices", {}, cookie)).body as Feed;
const put = (userId: string, tenantId: string | null, text: string, link: string | null = null) => { clock += 1000; return store.insertNotice({ id: `n${clock}`, userId, at: clock, text, tenantId, link }); };

describe("notification feed (phase 4a)", () => {
  it("shows only the person's own notices, of the session's company and their account, newest first", async () => {
    const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
    const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
    dir.addMember(B, jordan.id, "owner"); // Jordan is in two companies
    await put(jordan.id, A, "About Northwind", "/ws/work/ER-1");
    await put(jordan.id, B, "About Globex", "/ws/work/ER-9");
    await put(jordan.id, null, "Your password was changed");
    await put(casey.id, A, "Casey's own notice");
    const f = await feed(jordan.cookie);
    // newest first; the account notice of their first sign-in (an authenticator app added) is the oldest
    expect(f.notices.map((n) => n.text)).toEqual(["Your password was changed", "About Northwind", "An authenticator app was added to your account and new recovery codes were issued."]);
    expect(f.notices.find((n) => n.text === "About Northwind")).toMatchObject({ path: "/ws/work/ER-1", read: false });
    expect(JSON.stringify(f)).not.toContain(A); expect(JSON.stringify(f)).not.toContain(jordan.id); // no company or member ids
    // the same person in their other company: that company's notices and the account ones, never Northwind's
    expect((await call("POST", "auth/company", { company: "globex" }, jordan.cookie)).status).toBeLessThan(300);
    const g = await feed(jordan.cookie);
    expect(g.notices.map((n) => n.text)).toContain("About Globex"); expect(g.notices.map((n) => n.text)).not.toContain("About Northwind");
    expect((await feed(casey.cookie)).notices.map((n) => n.text)).toEqual(["Casey's own notice", "An authenticator app was added to your account and new recovery codes were issued."]);
  });

  it("pages newest first, counts unread, marks one or all read, never someone else's", async () => {
    const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
    const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
    store.notices.length = 0; // the account notices of their first sign-in (an authenticator app added)
    for (let i = 1; i <= 25; i++) await put(jordan.id, A, `Notice ${i}`);
    await put(casey.id, A, "Casey's notice");
    const p1 = await feed(jordan.cookie);
    expect(p1.notices).toHaveLength(20); expect(p1.notices[0].text).toBe("Notice 25"); expect(p1.unread).toBe(25); expect(p1.next).toMatch(/^\d+\.n\d+$/);
    const p2 = await feed(jordan.cookie, p1.next!);
    expect(p2.notices.map((n) => n.text)).toEqual(["Notice 5", "Notice 4", "Notice 3", "Notice 2", "Notice 1"]); expect(p2.next).toBeNull();
    expect((await call("GET", "me/notices/before/not-a-cursor", {}, jordan.cookie)).status).toBe(400);
    // mark one read
    const one = p1.notices[0].id;
    const r = await call("POST", `me/notices/${one}/read`, {}, jordan.cookie);
    expect(r.status).toBe(200); expect((r.body as { unread: number }).unread).toBe(24);
    expect((await feed(jordan.cookie)).notices[0].read).toBe(true);
    expect((await call("POST", `me/notices/${one}/read`, {}, jordan.cookie)).status).toBe(200); // again: no change, no error
    // someone else's notice: not found, and it stays unread
    const theirs = store.notices.find((n) => n.userId === casey.id)!;
    expect((await call("POST", `me/notices/${theirs.id}/read`, {}, jordan.cookie)).status).toBe(404);
    expect(theirs.readAt ?? null).toBeNull();
    expect((await call("POST", "me/notices/no-such-id/read", {}, jordan.cookie)).status).toBe(404);
    // mark all: only Jordan's
    const all = await call("POST", "me/notices/read-all", {}, jordan.cookie);
    expect(all.body).toMatchObject({ unread: 0 });
    expect(store.notices.filter((n) => n.userId === jordan.id && n.tenantId === A).every((n) => n.readAt != null)).toBe(true);
    expect(theirs.readAt ?? null).toBeNull(); expect((await feed(casey.cookie)).unread).toBe(1);
    // nothing about reading the feed goes into the audit log (a display preference, as the tours)
    expect(store.auditLog.some((e) => /notice/i.test(e.action))).toBe(false);
  });

  it("a session from another site cannot mark anything read; a workspace notice carries its company and only an internal link", async () => {
    const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
    await put(jordan.id, A, "x");
    const r: Req = { method: "POST", path: ["me", "notices", "read-all"], body: {}, ip: "198.51.100.7", cookies: { [COOKIE]: jordan.cookie }, headers: { origin: "https://evil.example", "content-type": "application/json" } };
    expect((await handle(d, r)).status).toBe(403);
    const actor = { id: jordan.id, name: "Jordan Avery", role: "admin", tenantId: A, ip: "198.51.100.7" };
    await ws.tx(actor, clock, async (t) => { await t.notify(jordan.id, "Inside", "/ws/work/ER-2"); await t.notify(jordan.id, "Outside", "https://evil.example/x"); await t.notify(jordan.id, "Inside", "/ws/work/ER-2"); });
    const mine = store.notices.filter((n) => n.text === "Inside" || n.text === "Outside");
    expect(mine).toHaveLength(2); // the same text to the same person once per change
    expect(mine.find((n) => n.text === "Inside")).toMatchObject({ tenantId: A, link: "/ws/work/ER-2" });
    expect(mine.find((n) => n.text === "Outside")).toMatchObject({ tenantId: A, link: null });
    for (const bad of ["//evil.example", "/ws/../x", "javascript:alert(1)", "/ws/work/ER-1?x=1", "/other/x"]) expect(noticeLink(bad)).toBeNull();
    expect(parseCursor("123.abc")).toEqual({ at: 123, id: "abc" }); expect(parseCursor("x.y")).toBeNull();
  });
});
