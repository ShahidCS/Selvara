import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/* Phase 4a, production mode (NEXT_PUBLIC_API_MODE=http): the bell's feed comes from the server. The service loads the newest page and the
   unread count, pages further, marks one or all read, keeps only internal pages to open, and is emptied on a company change. fetch is a stub
   answering like GET/POST /api/me/notices. */
const calls: { url: string; method: string }[] = [];
let reply: (url: string, method: string) => { status: number; json?: unknown } = () => ({ status: 200, json: {} });
let svc: typeof import("@/services/notices");
beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_API_MODE", "http"); vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/api");
  vi.resetModules();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const method = String(init.method || "GET"); calls.push({ url, method });
    const r = reply(url, method);
    return { ok: r.status < 400, status: r.status, statusText: "x", json: async () => r.json } as Response;
  });
  svc = await import("@/services/notices");
});
afterAll(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

const n = (id: string, read = false, path: string | null = "/ws/work/ER-1") => ({ id, at: "2027-01-15T08:00:00.000Z", text: `Notice ${id}`, path, read });
describe("the production bell's feed (phase 4a)", () => {
  it("loads the newest page and the unread count, then older pages", async () => {
    reply = (url) => url.endsWith("/me/notices") ? { status: 200, json: { notices: [n("b"), n("a", true)], unread: 3, next: "100.a" } } : { status: 200, json: { notices: [n("z")], unread: 3, next: null } };
    await svc.refreshNotices();
    expect(svc.noticeFeed.get()).toMatchObject({ unread: 3, next: "100.a", loaded: true }); expect(svc.noticeFeed.get().items.map((x) => x.id)).toEqual(["b", "a"]);
    await svc.moreNotices();
    expect(calls.at(-1)).toEqual({ url: "/api/me/notices/before/100.a", method: "GET" });
    expect(svc.noticeFeed.get().items.map((x) => x.id)).toEqual(["b", "a", "z"]); expect(svc.noticeFeed.get().next).toBeNull();
  });
  it("marks one read (once) and all read, with the server's unread count", async () => {
    reply = (url) => url.endsWith("/read-all") ? { status: 200, json: { marked: 2, unread: 0 } } : { status: 200, json: { unread: 2 } };
    await svc.markNoticeRead("b");
    expect(calls.at(-1)).toEqual({ url: "/api/me/notices/b/read", method: "POST" });
    expect(svc.noticeFeed.get().unread).toBe(2); expect(svc.noticeFeed.get().items.find((x) => x.id === "b")!.read).toBe(true);
    const before = calls.length; await svc.markNoticeRead("b"); expect(calls.length).toBe(before); // already read: no request
    expect(await svc.markAllNoticesRead()).toBe(2);
    expect(svc.noticeFeed.get().items.every((x) => x.read)).toBe(true); expect(svc.noticeFeed.get().unread).toBe(0);
  });
  it("opens only internal pages, and forgets everything on a company change", () => {
    expect(svc.safeNoticePath("/ws/work/ER-12")).toBe("/ws/work/ER-12");
    for (const bad of ["https://evil.example", "//evil.example", "/ws/../admin", "javascript:alert(1)", null, "/ws/work?x=1"]) expect(svc.safeNoticePath(bad)).toBeNull();
    svc.clearNotices(); expect(svc.noticeFeed.get()).toMatchObject({ items: [], unread: 0, loaded: false });
  });
  it("a failed load says so and keeps the bell working", async () => {
    reply = () => ({ status: 500, json: { error: "x" } });
    await svc.refreshNotices();
    expect(svc.noticeFeed.get().error).toMatch(/Could not load your notifications/);
  });
});
