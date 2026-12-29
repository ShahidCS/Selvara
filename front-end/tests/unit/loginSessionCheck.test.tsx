import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/* Production (NEXT_PUBLIC_API_MODE=http): /login is outside the app shell, whose session check never runs there. A page loaded straight onto
   /login (a bookmark, a reload, a full reload under `next dev`) asks the server once; arriving from the shell, whose check has been made, it
   does not ask again. A session the server confirms goes on to the start page, or back to the page the session ended on; a 401, a network
   error or a time-out leaves the form, and why the last session ended stays on screen. Each test is a new page load: the modules are loaded
   afresh. The test environment has no DOM, so LoginPage is rendered with the server renderer, which skips effects: `useEffect` is recorded
   instead and run here, on mount and then after each render only when its dependencies changed, as React does. Synthetic people and company
   only. */
const h = vi.hoisted(() => ({ effects: [] as { fn: () => unknown; deps?: readonly unknown[] }[], replace: vi.fn<(to: string) => Promise<boolean>>(async () => true) }));
vi.mock("react", async (orig) => {
  const R = await orig<typeof import("react")>();
  return { ...R, useEffect: (fn: () => unknown, deps?: readonly unknown[]) => { h.effects.push({ fn, deps }); } };
});
const router = { replace: h.replace, push: h.replace, asPath: "/login", pathname: "/login", events: { on: () => undefined, off: () => undefined } };
vi.mock("next/router", () => ({ useRouter: () => router }));

class MemoryStorage { private m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, String(v)); } removeItem(k: string) { this.m.delete(k); } clear() { this.m.clear(); } }
const local = new MemoryStorage(); const tab = new MemoryStorage();
const win = { location: { hash: "", pathname: "/login", search: "" }, history: { replaceState: vi.fn() } };
type Reply = { status: number; json?: unknown };
const calls: { url: string; method: string }[] = [];
let reply: (url: string) => Reply | Promise<Reply> = () => ({ status: 401 });

let LoginPage: typeof import("@/features/auth/LoginPage").LoginPage;
let store: typeof import("@/lib/store"); let auth: typeof import("@/services/authApi"); let ends: typeof import("@/lib/sessionEnd"); let rbac: typeof import("@/lib/rbac");
beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_API_MODE", "http"); vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.example.test");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, method: String(init.method || "GET") });
    const r = await reply(url);
    return { ok: r.status < 400, status: r.status, statusText: "x", json: async () => r.json } as Response;
  });
  vi.stubGlobal("localStorage", local); vi.stubGlobal("sessionStorage", tab); vi.stubGlobal("window", win);
});
afterAll(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });
beforeEach(async () => {
  local.clear(); tab.clear(); calls.length = 0; win.location.hash = ""; reply = () => ({ status: 401 });
  vi.resetModules(); // a new page load: a fresh store, and nothing has asked about the session yet
  ({ LoginPage } = await import("@/features/auth/LoginPage"));
  store = await import("@/lib/store"); auth = await import("@/services/authApi"); ends = await import("@/lib/sessionEnd"); rbac = await import("@/lib/rbac");
});

/** One render of the page; the effects whose dependencies changed since the last render then run, in order. */
let last: (readonly unknown[] | undefined)[] | null = null;
function render(): string {
  h.effects.length = 0;
  const html = renderToStaticMarkup(<LoginPage />);
  const now = h.effects.splice(0);
  now.forEach((e, i) => {
    const before = last?.[i];
    if (!last || !e.deps || !before || e.deps.length !== before.length || e.deps.some((d, j) => !Object.is(d, before[j]))) e.fn();
  });
  last = now.map((e) => e.deps);
  return html;
}
const mount = () => { last = null; return render(); };
/** Lets the stubbed request and everything chained on it finish. */
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };
const sessionChecks = () => calls.filter((c) => c.url === "https://api.example.test/auth/session" && c.method === "GET").length;
const SESSION = { roleId: "admin", who: "Alex Kim", company: { ref: "acme-eu", name: "Acme Test Co" }, companies: [{ ref: "acme-eu", name: "Acme Test Co", role: "admin" }] };
const keep = (path: string, who = "Alex Kim|admin") => tab.setItem("selvara.resume", JSON.stringify({ path, who, at: Date.now(), why: "ended" }));

describe("production /login: a page loaded straight onto it asks the server once", () => {
  it("a page loaded onto /login with a session the server confirms goes on to the role's start page", async () => {
    reply = (url) => (url.endsWith("/auth/session") ? { status: 200, json: SESSION } : { status: 404 });
    expect(mount()).toContain("Work email"); // the form is there while the server answers
    expect(sessionChecks()).toBe(1);
    await settle();
    expect(store.appStore.get()).toEqual(expect.objectContaining({ signedIn: true, role: "admin", who: "Alex Kim" }));
    render();
    expect(h.replace).toHaveBeenCalledTimes(1);
    expect(h.replace).toHaveBeenCalledWith(rbac.landingPath("admin", "ws"));
    expect(sessionChecks()).toBe(1); // once: a later render does not ask again
  });

  it("a browser that remembers being signed in is not trusted: it asks the server too, and goes on once the session is confirmed", async () => {
    local.setItem(store.PKEY, JSON.stringify({ role: "admin", signedIn: true, who: "Alex Kim" }));
    reply = () => ({ status: 200, json: SESSION });
    mount(); expect(sessionChecks()).toBe(1);
    await settle(); render();
    expect(h.replace).toHaveBeenCalledWith(rbac.landingPath("admin", "ws"));
  });

  it("with a 401 it stays on the form, and why the last session ended stays on screen", async () => {
    keep("/ws/policies");
    expect(mount()).toContain(ends.SESSION_ENDED);
    await settle();
    const html = render();
    expect(store.appStore.get().signedIn).toBe(false);
    expect(h.replace).not.toHaveBeenCalled();
    expect(html).toContain("Work email"); expect(html).toContain(ends.SESSION_ENDED);
    expect(ends.peekResume()).toEqual(expect.objectContaining({ path: "/ws/policies", why: "ended" })); // still there for the next sign-in
  });

  it("a network error or a time-out is not a signed-out answer: it leaves the form and records nothing", async () => {
    reply = () => { throw new TypeError("Failed to fetch"); };
    mount(); await settle();
    const html = render();
    expect(sessionChecks()).toBe(1);
    expect(h.replace).not.toHaveBeenCalled();
    expect(html).toContain("Work email"); expect(html).not.toContain(ends.SESSION_ENDED);
    expect(tab.getItem("selvara.resume")).toBeNull(); // no "Your session ended" for a session not known to have ended
  });

  it("a confirmed session goes back to the page the same person's session ended on", async () => {
    keep("/ws/policies");
    reply = () => ({ status: 200, json: SESSION });
    mount(); await settle(); render();
    expect(h.replace).toHaveBeenCalledWith("/ws/policies");
  });

  it("arriving from the shell, whose check has been made, it does not ask again; the shell's answer still moves it on", async () => {
    // after a sign-out, or a session the server ended: the shell asked when it mounted
    reply = () => ({ status: 401 });
    await auth.confirmSession();
    mount(); await settle(); render();
    expect(sessionChecks()).toBe(1);
    expect(h.replace).not.toHaveBeenCalled();
    // a fresh browser sent to /login by the shell while the shell's check is still on its way
    vi.resetModules(); calls.length = 0;
    ({ LoginPage } = await import("@/features/auth/LoginPage")); store = await import("@/lib/store"); auth = await import("@/services/authApi");
    reply = () => ({ status: 200, json: SESSION });
    const shell = auth.confirmSession();
    mount();
    expect(sessionChecks()).toBe(1); // the shell's, not a second one
    await shell; render();
    expect(h.replace).toHaveBeenCalledWith(rbac.landingPath("admin", "ws"));
  });

  it("an answer the server gave before this page mounted is kept: the person goes on, and is not left on the form", async () => {
    // the order that stranded a signed-in person: the shell's check was answered while this page's code was still loading
    reply = () => ({ status: 200, json: SESSION });
    await auth.confirmSession();
    mount(); await settle(); render();
    expect(store.appStore.get().signedIn).toBe(true);
    expect(sessionChecks()).toBe(1); // the shell's; this page had no need to ask
    expect(h.replace).toHaveBeenCalledWith(rbac.landingPath("admin", "ws"));
  });

  it("an answer of signed out given before this page mounted leaves the form, even if the browser remembers being signed in", async () => {
    reply = () => ({ status: 401 });
    await auth.confirmSession();
    local.setItem(store.PKEY, JSON.stringify({ role: "admin", signedIn: true, who: "Alex Kim" }));
    mount(); await settle(); render();
    expect(store.appStore.get().signedIn).toBe(false);
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("an invitation is shown to a signed-in person, who signs out to accept it or stays signed in", async () => {
    reply = (url) => (url.endsWith("/auth/session") ? { status: 200, json: SESSION } : url.endsWith("/auth/invitations/context") ? { status: 200, json: { company: "Contoso Test", role: "Member", invitedBy: "Robin Vale", expiresAt: 1_800_000_000_000 } } : { status: 204 });
    win.location.hash = `#invite=${"A".repeat(43)}`;
    mount(); await settle(); const html = render(); // the hook states are gone on each server render: the page is asked for in its parts below
    expect(sessionChecks()).toBe(1); expect(html).toBeTruthy();
    const { InviteSignedIn } = await import("@/features/auth/LoginPage");
    const panel = renderToStaticMarkup(<InviteSignedIn who="Alex Kim" ctx={{ company: "Contoso Test", role: "Member", invitedBy: "Robin Vale", expiresAt: 1_800_000_000_000 }} onKeep={() => undefined} />);
    for (const t of ["Robin Vale invited you to Contoso Test", "signed in as <b>Alex Kim</b>", "Sign out and accept", "Stay signed in"]) expect(panel).toContain(t);
  });

  it.each([["an invitation", `#invite=${"A".repeat(43)}`], ["a password recovery", `#recover=${"A".repeat(43)}`], ["a sign-in", `#magic=${"A".repeat(43)}`], ["a reset", "#access_token=a&refresh_token=b&type=recovery"]])("opened from %s link, the page stays even when this browser remembers a sign-in", async (_what, hash) => {
    store.appStore.set({ hydrated: true, signedIn: true, role: "admin", who: "Alex Kim" }); h.replace.mockClear(); win.location.hash = hash;
    mount(); expect(h.replace).not.toHaveBeenCalled(); await settle();
  });

  it("opened from a reset link, the page is for that link and does not ask", async () => {
    win.location.hash = "#access_token=a1&refresh_token=r1&type=recovery";
    mount(); await settle();
    expect(sessionChecks()).toBe(0);
    expect(win.history.replaceState).toHaveBeenCalled(); // the link is taken out of the address
  });
});

describe("production session check: an answer that arrives after a sign-in completed changes nothing", () => {
  /** A reply that comes when the test says: `answer` with a status, or `fail` as the network does (offline, a time-out). */
  const later = () => { let answer!: (r: Reply) => void; let fail!: (e: Error) => void; const p = new Promise<Reply>((ok, no) => { answer = ok; fail = no; }); return { p, answer, fail }; };
  const VERIFY = { roleId: "admin", who: "Alex Kim", person: "Alex Kim", previous: null, failedSince: 0 };

  it("a late 401 or time-out does not sign out the person who just signed in", async () => {
    for (const end of [{ status: 401 }, null]) {
      store.appStore.set({ signedIn: false, who: null });
      const s = later();
      reply = (url) => (url.endsWith("/auth/session") ? s.p : { status: 200, json: VERIFY });
      const check = auth.confirmSession(() => { throw new Error("nothing ended"); });
      await auth.completeSignIn("t1", "123456");
      expect(store.appStore.get().signedIn).toBe(true);
      if (end) s.answer(end); else s.fail(new TypeError("Failed to fetch"));
      expect(await check).toBe(true);
      expect(store.appStore.get()).toEqual(expect.objectContaining({ signedIn: true, who: "Alex Kim" }));
    }
  });

  it("a late answer for the previous session does not put back its role", async () => {
    const s = later();
    reply = (url) => (url.endsWith("/auth/session") ? s.p : { status: 200, json: VERIFY });
    const check = auth.confirmSession();
    await auth.completeSignIn("t1", "123456");
    s.answer({ status: 200, json: { roleId: "employee", who: "Sam Lee", company: null, companies: [] } });
    await check;
    expect(store.appStore.get()).toEqual(expect.objectContaining({ signedIn: true, role: "admin", who: "Alex Kim" }));
  });

  it("a check with no sign-in in between still applies its answer", async () => {
    store.appStore.set({ signedIn: true, who: "Alex Kim" });
    reply = () => ({ status: 401 });
    expect(await auth.confirmSession()).toBe(false);
    expect(store.appStore.get().signedIn).toBe(false);
  });
});
