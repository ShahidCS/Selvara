import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPANY_CHANGED, COMPANY_CHANGED_MSG, PLATFORM_TAG } from "@/lib/companyHeader";

/* Production (NEXT_PUBLIC_API_MODE=http), CONTROLS.md ACC-13: every signed-in request names the company its page was loaded for, and when the
   session has moved to another one the page keeps what it shows, reads nothing more and says so. fetch is a stub; synthetic names only. */
const calls: { url: string; method: string; company: string | null }[] = [];
let reply: (path: string, method: string) => { status: number; json?: unknown } = () => ({ status: 200, json: {} });
let auth: typeof import("@/services/authApi"); let http: typeof import("@/services/http"); let ws: typeof import("@/services/ws"); let page: typeof import("@/lib/pageCompany");
let files: typeof import("@/services/files"); let support: typeof import("@/services/support"); let data: typeof import("@/lib/data"); let hold: typeof import("@/lib/recordHold");
let notices: typeof import("@/services/notices");
let stop: () => void = () => undefined;
beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_API_MODE", "http"); vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "/api"); vi.resetModules();
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} }); vi.stubGlobal("document", { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const method = String(init.method || "GET"); const p = url.replace(/^\/api/, ""); calls.push({ url: p, method, company: new Headers(init.headers).get("X-Selvara-Company") });
    const r = reply(p, method); return new Response(r.status === 204 ? null : JSON.stringify(r.json ?? {}), { status: r.status, headers: { "content-type": "application/json" } });
  });
  auth = await import("@/services/authApi"); http = await import("@/services/http"); ws = await import("@/services/ws"); page = await import("@/lib/pageCompany"); files = await import("@/services/files");
  support = await import("@/services/support"); data = await import("@/lib/data"); hold = await import("@/lib/recordHold"); notices = await import("@/services/notices");
  stop = auth.watchCompany();
});
afterAll(() => { stop(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

const ACME = { ref: "acme-eu", name: "Acme Test Co" }, GLOBEX = { ref: "globex-uk", name: "Globex Test Ltd" };
const session = (company: typeof ACME | null, roleId = "admin") => ({ status: 200, json: { roleId, who: "Jordan Avery", company, companies: [], duties: [] } });
const moved = { status: 409, json: { error: COMPANY_CHANGED_MSG, code: COMPANY_CHANGED } };
const now = () => page.companyChange.get().now;
/** The page is loaded in `company`: the server confirms the session. */
const load = async (company: typeof ACME | null, roleId = "admin") => { (await import("@/lib/session")).signOut(false); reply = () => session(company, roleId); await auth.signOut(); await auth.confirmSession(); calls.length = 0; };
beforeEach(() => load(ACME));

describe("the company header", () => {
  it("is on every kind of request: reads, changes, uploads, downloads and exports; not on the sign-in calls, the vendor portal or the Trust Center", async () => {
    reply = () => ({ status: 200, json: {} });
    await http.apiFetch("/ws/members"); await http.apiFetch("/ws/risks", { method: "POST", body: "{}" }); await http.apiFetch("/me/tours", { method: "PUT", body: "{}" });
    await files.fetchFile("/files/evidence/EV-1/f1", "download"); await ws.wsUpload("/ws/kb-docs", new File(["x"], "notes.pdf"));
    expect(calls.length).toBeGreaterThan(5); expect(new Set(calls.map((c) => c.company))).toEqual(new Set(["acme-eu"])); calls.length = 0;
    await http.apiFetch("/auth/session"); await http.apiFetch("/vendor-portal/session"); await http.apiFetch("/trust-public/acme-eu");
    expect(calls.map((c) => c.company)).toEqual([null, null, null]);
  });
  it("no request leaves by another way: only the shared client calls fetch (the vendor portal has its own session)", () => {
    const at: string[] = []; const walk = (dir: string) => { for (const e of readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) { if (f !== path.join("src", "server")) walk(f); } else if (/\.tsx?$/.test(e.name) && /(^|[^\w.])fetch\(|sendBeacon|XMLHttpRequest|new EventSource|new WebSocket/.test(readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ""))) at.push(f); } };
    walk("src"); expect(at.sort()).toEqual([path.join("src", "features", "vendorportal", "ApiVendorPortal.tsx"), path.join("src", "services", "http.ts")]);
  });
  it("is the platform's on platform staff's pages, and the support session's company on that session's own calls", async () => {
    await load(null, "support"); reply = () => ({ status: 200, json: {} });
    await http.apiFetch("/admin/support"); await support.viewCompany("globex-uk", "members"); await support.closeSession("globex-uk");
    expect(calls.map((c) => c.company)).toEqual([PLATFORM_TAG, "globex-uk", "globex-uk"]);
  });
  it("is not sent before the server has confirmed the session, or after signing out", async () => {
    reply = () => ({ status: 204 }); await auth.signOut(); calls.length = 0;
    reply = () => ({ status: 200, json: {} }); await http.apiFetch("/me/tours"); expect(calls.map((c) => c.company)).toEqual([null]);
  });
});

describe("when the session moved to another company", () => {
  it("a refused change says where the session is now, and the page goes back to normal when the session does", async () => {
    reply = (p) => p === "/auth/session" ? session(GLOBEX) : moved;
    await expect(http.apiFetch("/ws/risks", { method: "POST", body: "{}" })).rejects.toMatchObject({ status: 409, code: COMPANY_CHANGED, message: COMPANY_CHANGED_MSG });
    await vi.waitFor(() => expect(now()).toEqual({ name: GLOBEX.name, roleId: "admin" }));
    await http.apiFetch("/ws/members").catch(() => undefined); expect(calls.at(-1)!.company ?? "acme-eu").toBe("acme-eu"); // still this page's company, never the new one
    page.sessionCompanyIs(ACME.ref, ACME.name, "admin"); expect(now()).toBeNull();
  });
  it("a refresh stops at the first refusal: what is on screen stays, with no message that something could not be loaded", async () => {
    reply = (p) => p === "/ws/members" ? { status: 200, json: [{ id: "u1", name: "Jordan Avery", role: "admin" }] } : p === "/ws/data/issues" ? { status: 200, json: { issues: [{ id: "ISS-1", title: "Kept" }], approvals: [] } } : { status: 500, json: {} };
    await ws.openWorkspace(); expect(ws.wsMeta.get()).toMatchObject({ ready: true, loading: false }); expect(data.DATA.issues).toHaveLength(1);
    ws.wsMeta.set({ error: "" }); reply = (p) => p === "/auth/session" ? session(GLOBEX) : moved; calls.length = 0;
    await ws.loadWorkspace();
    expect(calls.filter((c) => c.url.startsWith("/ws/")).map((c) => c.url)).toEqual(["/ws/members"]);
    expect(data.DATA.issues.map((x) => x.title)).toEqual(["Kept"]); expect(ws.wsMeta.get()).toMatchObject({ error: "", loading: false, ready: true, members: [{ id: "u1" }] });
    notices.noticeFeed.set({ error: "" }); await notices.refreshNotices(); expect(notices.noticeFeed.get().error).toBe("");
  });
  it("a first load that is refused shows no records at all, not an empty company", async () => {
    reply = (p) => p === "/auth/session" ? session(GLOBEX) : moved; await ws.openWorkspace(); expect(ws.wsMeta.get()).toMatchObject({ ready: false, loading: true, error: "" });
    reply = () => ({ status: 500, json: {} }); await ws.loadWorkspace(); expect(ws.wsMeta.get()).toMatchObject({ ready: true, loading: false });
  });
  it("another tab's message is enough, and the tab that switches says so to the others but not to itself", async () => {
    const other = new BroadcastChannel("selvara-company"); const heard: unknown[] = []; other.onmessage = (e) => { heard.push((e as MessageEvent).data); };
    try {
      other.postMessage({ ref: GLOBEX.ref, name: GLOBEX.name, roleId: "analyst" }); await vi.waitFor(() => expect(now()).toEqual({ name: GLOBEX.name, roleId: "analyst" }));
      other.postMessage({ ref: ACME.ref, name: ACME.name, roleId: "admin" }); await vi.waitFor(() => expect(now()).toBeNull());
      reply = (p) => p === "/auth/company" ? { status: 200, json: { roleId: "owner", company: GLOBEX } } : { status: 200, json: {} };
      await auth.switchCompany(GLOBEX.ref); await vi.waitFor(() => expect(heard).toEqual([{ ref: GLOBEX.ref, name: GLOBEX.name, roleId: "owner" }])); expect(now()).toBeNull();
      await http.apiFetch("/ws/members"); expect(calls.at(-1)!.company).toBe(GLOBEX.ref);
    } finally { other.close(); }
  });
});

describe("a page that still holds text typed from an older version of a record", () => {
  it("sends the older version with a change, so the server refuses it, and the current one once the text is gone", () => {
    const list = { issues: [{ id: "ISS-7", _v: 5 }], risks: [{ id: "R-1", _v: 2 }] };
    expect(ws.recordVersionFor("/ws/issues/ISS-7/rca", list)).toBe(5);
    const a = hold.holdVersion("ISS-7", 4); const b = hold.holdVersion("ISS-7", 3); expect(ws.recordVersionFor("/ws/issues/ISS-7/rca", list)).toBe(3); expect(ws.recordVersionFor("/ws/risks/R-1", list)).toBe(2);
    b(); expect(ws.recordVersionFor("/ws/issues/ISS-7/rca", list)).toBe(4); a(); expect(ws.recordVersionFor("/ws/issues/ISS-7/rca", list)).toBe(5); expect(hold.heldVersion("ISS-7")).toBeNull();
  });
  it("reads the id where the address keeps it, and sends the held version of a record that is not in the loaded lists", () => {
    const list = { ai: [{ id: "AI-01", _v: 4 }] };
    expect(ws.recordVersionFor("/ws/ai/systems/AI-01", list)).toBe(4); expect(ws.recordVersionFor("/ws/ai/systems/AI-01/oversight", list)).toBe(4);
    expect(ws.recordVersionFor("/ws/ai/systems", list)).toBeNull(); expect(ws.recordVersionFor("/ws/ai/shadow/AI-01/dismiss", list)).toBeNull();
    expect(ws.recordVersionFor("/ws/vendor-questionnaires/VQ-1/answers", list)).toBeNull();
    const done = hold.holdVersion("VQ-1", 2); expect(ws.recordVersionFor("/ws/vendor-questionnaires/VQ-1/answers", list)).toBe(2); done(); expect(ws.recordVersionFor("/ws/vendor-questionnaires/VQ-1/answers", list)).toBeNull();
  });
});
