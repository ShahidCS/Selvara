import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/* Production mode (NEXT_PUBLIC_API_MODE=http): there are no demo accounts and every sign-in step goes to the server. The modules are loaded fresh
   with the production settings; fetch is a stub that records each call and answers like the API contract in docs/security/CONTROLS.md. */
const calls: { url: string; method: string; body: unknown; credentials?: string; keepalive?: boolean }[] = [];
type Reply = { status: number; json?: unknown };
let reply: (url: string) => Reply | Promise<Reply> = () => ({ status: 200, json: {} });
let session: typeof import("@/lib/session"); let auth: typeof import("@/services/authApi"); let store: typeof import("@/lib/store");
beforeAll(async () => {
  vi.stubEnv("NEXT_PUBLIC_API_MODE", "http"); vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.example.test");
  vi.resetModules();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, method: String(init.method || "GET"), body: init.body ? JSON.parse(String(init.body)) : undefined, credentials: init.credentials as string, ...(init.keepalive ? { keepalive: true } : {}) });
    const r = await reply(url);
    return { ok: r.status < 400, status: r.status, statusText: "x", json: async () => r.json } as Response;
  });
  session = await import("@/lib/session"); auth = await import("@/services/authApi"); store = await import("@/lib/store");
});
afterAll(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

describe("production sign-in", () => {
  it("has no demo accounts", () => {
    expect(session.DEMO_ENABLED).toBe(false);
  });
  it("sends the first step to the server with the session cookie, and maps its answers to the generic messages", async () => {
    reply = () => ({ status: 200, json: { step: "mfa", ticket: "t1", method: "totp" } });
    const st = await auth.signIn("alex.kim@company.example", "Lantern-orbit-Quince-71");
    expect(st).toEqual({ step: "mfa", ticket: "t1", method: "totp" });
    expect(calls.at(-1)).toEqual(expect.objectContaining({ url: "https://api.example.test/auth/sign-in", method: "POST", credentials: "include" }));
    reply = () => ({ status: 401 }); await expect(auth.signIn("x@company.example", "y")).rejects.toThrow(session.SIGNIN_FAILED);
    reply = () => ({ status: 428 }); await expect(auth.signIn("x@company.example", "y")).rejects.toBeInstanceOf(session.ChallengeRequired);
    reply = () => ({ status: 403 }); await expect(auth.signIn("x@company.example", "y")).rejects.toThrow(/network is blocked/);
    reply = () => ({ status: 423 }); await expect(auth.signIn("x@company.example", "y")).rejects.toThrow(/Too many attempts/);
  });
  it("an empty 202 answer (a request to join, a reset link, a sign-in link) is success, not an error", async () => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, method: String(init.method || "GET"), body: init.body ? JSON.parse(String(init.body)) : undefined });
      return { ok: true, status: 202, statusText: "Accepted", json: async () => JSON.parse("") } as Response; // as a real empty body: json() throws
    });
    try {
      await expect(auth.requestReset("alex.kim@company.example")).resolves.toEqual(expect.objectContaining({ token: null }));
      await expect(auth.requestMagicLink("alex.kim@company.example")).resolves.toEqual({ token: null });
      expect(calls.at(-1)).toEqual(expect.objectContaining({ url: "https://api.example.test/auth/magic-link/request", body: { email: "alex.kim@company.example" } }));
      await expect(auth.requestToJoin({ name: "Alex Kim", email: "alex.kim@company.example", password: "Lantern-orbit-Quince-71" })).resolves.toBeUndefined();
    } finally {
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        calls.push({ url, method: String(init.method || "GET"), body: init.body ? JSON.parse(String(init.body)) : undefined, credentials: init.credentials as string, ...(init.keepalive ? { keepalive: true } : {}) });
        const r = await reply(url);
        return { ok: r.status < 400, status: r.status, statusText: "x", json: async () => r.json } as Response;
      });
    }
  });
  it("email first asks the server which step to show, and falls back to the password when it cannot", async () => {
    reply = () => ({ status: 200, json: { method: "sso" } }); expect(await auth.signInMethod("riley@northwind.example")).toBe("sso");
    expect(calls.at(-1)).toEqual(expect.objectContaining({ url: "https://api.example.test/auth/sign-in/method", body: { email: "riley@northwind.example" } }));
    reply = () => ({ status: 429 }); expect(await auth.signInMethod("riley@northwind.example")).toBe("password");
  });
  it("the invitation page tells an invalid link (404) from a server it could not ask", async () => {
    reply = () => ({ status: 200, json: { company: "Northwind", role: "Member", invitedBy: "Jordan Test", expiresAt: 1 } }); expect(await auth.inviteContext("t")).toEqual(expect.objectContaining({ company: "Northwind" }));
    reply = () => ({ status: 404 }); expect(await auth.inviteContext("t")).toBe("invalid");
    reply = () => ({ status: 429 }); expect(await auth.inviteContext("t")).toBeNull();
  });
  it("a demo account email is just an unknown email to the server", async () => {
    reply = () => ({ status: 401 });
    await expect(auth.signIn("jordan.avery@demo.selvara.test", ["selvara", "demo"].join("-"))).rejects.toThrow(session.SIGNIN_FAILED);
    expect(store.appStore.get().signedIn).toBe(false);
  });
  it("the second step is verified by the server, which then sets who is signed in", async () => {
    reply = () => ({ status: 200, json: { roleId: "employee", who: "Alex Kim", person: "Alex Kim", previous: null, failedSince: 0 } });
    await auth.completeSignIn("t1", "123456");
    expect(calls.at(-1)).toEqual(expect.objectContaining({ url: "https://api.example.test/auth/sign-in/verify", body: { ticket: "t1", code: "123456", recovery: false } }));
    expect(store.appStore.get()).toEqual(expect.objectContaining({ signedIn: true, role: "employee", who: "Alex Kim" }));
  });
  it("a reset request shows no link: the server emails it", async () => {
    reply = () => ({ status: 202 });
    expect(await auth.requestReset("alex.kim@company.example")).toEqual({ token: null });
    expect(calls.at(-1)!.url).toBe("https://api.example.test/auth/password/reset-request");
  });
  it("the session carries the company and the companies to switch to; switching takes the role the server returns", async () => {
    reply = () => ({ status: 200, json: { roleId: "admin", who: "Alex Kim", company: { ref: "acme-eu", name: "Acme Test Co" }, companies: [{ ref: "acme-eu", name: "Acme Test Co", role: "admin" }, { ref: "globex-uk", name: "Globex Test Ltd", role: "employee" }] } });
    expect(await auth.confirmSession()).toBe(true);
    expect(store.appStore.get()).toEqual(expect.objectContaining({ role: "admin", company: { ref: "acme-eu", name: "Acme Test Co" } }));
    expect(store.appStore.get().companies.map((c) => c.ref)).toEqual(["acme-eu", "globex-uk"]);
    reply = () => ({ status: 200, json: { roleId: "employee", company: { ref: "globex-uk", name: "Globex Test Ltd" } } });
    await auth.switchCompany("globex-uk");
    expect(calls.at(-1)).toEqual(expect.objectContaining({ url: "https://api.example.test/auth/company", method: "POST", body: { company: "globex-uk" } }));
    expect(store.appStore.get()).toEqual(expect.objectContaining({ role: "employee", company: { ref: "globex-uk", name: "Globex Test Ltd" } }));
  });
  it("a session the server no longer knows signs out on load", async () => {
    reply = () => ({ status: 401 });
    expect(await auth.confirmSession()).toBe(false);
    expect(store.appStore.get().signedIn).toBe(false);
  });
  it("why it signed out is kept only for a 401 to a tab that was signed in, before it signs out; a network error or another answer keeps nothing", async () => {
    const run = async (r: () => Reply, signedIn: boolean) => {
      store.appStore.set({ signedIn, role: "admin", who: signedIn ? "Alex Kim" : null }); reply = r;
      const seen: boolean[] = []; // whether the tab was still signed in when the reason was kept
      expect(await auth.confirmSession(() => seen.push(store.appStore.get().signedIn))).toBe(false);
      expect(store.appStore.get().signedIn).toBe(false);
      return seen;
    };
    expect(await run(() => ({ status: 401 }), true)).toEqual([true]); // the server ended it: kept once, while the page and person are known
    expect(await run(() => { throw new TypeError("Failed to fetch"); }, true)).toEqual([]); // offline: not known to have ended
    expect(await run(() => ({ status: 500 }), true)).toEqual([]);
    expect(await run(() => ({ status: 403 }), true)).toEqual([]);
    expect(await run(() => ({ status: 401 }), false)).toEqual([]); // never signed in on this tab: no session ended
  });
});

describe("production sign-out", () => {
  it("a quick answer from the server signs this tab out at once", async () => {
    store.appStore.set({ role: "admin", signedIn: true }); calls.length = 0;
    reply = () => ({ status: 200 });
    const t = Date.now(); await auth.signOut();
    expect(Date.now() - t).toBeLessThan(auth.SIGN_OUT_WAIT_MS);
    expect(store.appStore.get().signedIn).toBe(false);
    expect(calls.at(-1)).toEqual(expect.objectContaining({ url: "https://api.example.test/auth/sign-out", method: "POST", credentials: "include", keepalive: true }));
  });
  it("a slow server: the tab signs out after SIGN_OUT_WAIT_MS, and a new sign-in waits for the server's answer before it starts", async () => {
    vi.useFakeTimers();
    try {
      store.appStore.set({ role: "admin", signedIn: true }); calls.length = 0;
      let answer: (() => void) | null = null;
      reply = (url) => (url.endsWith("/auth/sign-out") ? new Promise<Reply>((r) => { answer = () => r({ status: 200 }); }) : { status: 200, json: {} });
      let done = false; const out = auth.signOut().then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(auth.SIGN_OUT_WAIT_MS - 100);
      expect(done).toBe(false); // still waiting for the server, within the limit
      expect(store.appStore.get().signedIn).toBe(true);
      await vi.advanceTimersByTimeAsync(200); await out;
      expect(store.appStore.get().signedIn).toBe(false); // the page can go to the sign-in page now
      // the server has still not answered: its reply will clear the session cookie, so a new sign-in is held until it arrives
      reply = (url) => (url.endsWith("/auth/sign-in") ? { status: 200, json: { step: "mfa", ticket: "t2", method: "totp" } } : { status: 200 });
      const next = auth.signIn("alex.kim@company.example", "Lantern-orbit-Quince-71");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls.some((c) => c.url.endsWith("/auth/sign-in"))).toBe(false);
      expect(answer).not.toBeNull(); answer!();
      expect(await next).toEqual({ step: "mfa", ticket: "t2", method: "totp" });
      expect(calls.at(-1)!.url).toBe("https://api.example.test/auth/sign-in");
    } finally { vi.useRealTimers(); }
  });
});

describe("production workspace loading", () => {
  it("platform staff have no company workspace: nothing is requested from it", async () => {
    const ws = await import("@/services/ws");
    store.appStore.set({ role: "super", signedIn: true, company: null }); calls.length = 0;
    reply = () => ({ status: 200, json: {} });
    await ws.loadWorkspace();
    expect(calls.filter((c) => c.url.includes("/ws/"))).toEqual([]);
    expect(ws.wsMeta.get().error).toBe("");
  });
  it("one module that fails does not stop the others, and the failure is named", async () => {
    const ws = await import("@/services/ws");
    store.appStore.set({ role: "admin", signedIn: true, company: { ref: "acme-eu", name: "Acme" } }); calls.length = 0;
    reply = (url) => (url.endsWith("/ws/data/risk") ? { status: 500 } : { status: 200, json: {} });
    await ws.loadWorkspace();
    const asked = calls.map((c) => c.url.replace("https://api.example.test", ""));
    expect(asked).toContain("/ws/data/risk");
    expect(asked.indexOf("/ws/data/issues")).toBeGreaterThan(-1); // modules after the failing one are still loaded
    expect(asked.indexOf("/ws/data/vendors")).toBeGreaterThan(asked.indexOf("/ws/data/risk"));
    expect(ws.wsMeta.get().error).toMatch(/Could not load .*Risk Register/);
  });
  it("an Internal Auditor's registers keep the records the server sent, never the Overview's figures; a duty that has ended is not a loading error", async () => {
    const ws = await import("@/services/ws"); const { DATA } = await import("@/lib/data"); const { setDutyMods } = await import("@/lib/rbac"); const { AUDITOR_READ_MODS } = await import("@/lib/duties");
    const masked = { risks: [{ id: "#1", title: "", owner: "", status: "Open", l: 3, i: 3, rl: 2, ri: 2 }], issues: [{ id: "#1", title: "", owner: "" }], vendors: [{ id: "#1", name: "" }], audits: [{ id: "#1", name: "", stage: "Fieldwork", progress: 10 }], controls: [{ id: "GOV-1", title: "", owner: "" }] };
    const full: Record<string, unknown> = { risk: { risks: [{ id: "RK-01", title: "Ransomware", owner: "Owen Hart", status: "Open", l: 3, i: 3, rl: 2, ri: 2 }], parties: [], snapshots: [], approvals: [] }, issues: { issues: [{ id: "R-61", title: "Stale accounts", owner: "Owen Hart" }], approvals: [] },
      vendors: { vendors: [{ id: "V-001", name: "Example Vendor" }], requests: [], approvals: [] }, audits: { audits: [{ id: "AUD-01", name: "Surveillance", findings: [] }], auditors: [] }, controls: { controls: [{ id: "GOV-1", title: "Policy set", owner: "Owen Hart" }], tests: [], approvals: [] } };
    const answer = (ended: boolean) => (url: string) => { const m = url.split("/ws/data/")[1]; if (m === "overview") return { status: 200, json: masked }; if (ended && AUDITOR_READ_MODS.includes(m) && m !== "policies" && m !== "access" && m !== "questionnaires") return { status: 403, json: { error: "Not permitted." } }; return { status: 200, json: full[m] ?? {} }; };
    store.appStore.set({ role: "employee", signedIn: true, company: { ref: "acme-eu", name: "Acme" } });
    try {
      setDutyMods(AUDITOR_READ_MODS); reply = answer(false); await ws.loadWorkspace().catch(() => undefined);
      expect(DATA.risks[0]).toMatchObject({ id: "RK-01", title: "Ransomware" }); expect(DATA.issues[0]).toMatchObject({ id: "R-61", title: "Stale accounts" }); expect(DATA.vendors[0]).toMatchObject({ name: "Example Vendor" });
      expect(DATA.audits[0]).toMatchObject({ id: "AUD-01", name: "Surveillance" }); expect(DATA.controls[0]).toMatchObject({ title: "Policy set" });
      reply = answer(true); await ws.loadWorkspace();
      expect(ws.wsMeta.get().error).not.toMatch(/Could not load (Controls|Audit Logs|Risk)/); expect(ws.wsMeta.get().error).not.toMatch(/Audit Logs/);
      setDutyMods([]); store.appStore.set({ role: "employee", signedIn: true, company: { ref: "acme-us", name: "Acme US" } }); reply = answer(false); await ws.loadWorkspace(); // no duty: the figures, and audits hold an empty findings list
      expect(DATA.risks[0]).toMatchObject({ id: "#1", title: "" }); expect(DATA.audits[0]).toMatchObject({ id: "#1", findings: [] });
    } finally { setDutyMods([]); }
  });
  it("a duty that ended closes and empties the modules it opened in the next load, and leaves the records the role itself is sent", async () => {
    const ws = await import("@/services/ws"); const { DATA } = await import("@/lib/data"); const { WS_AUDIT } = await import("@/lib/audit"); const { modAllowed, setDutyMods } = await import("@/lib/rbac"); const { AUDITOR_READ_MODS } = await import("@/lib/duties"); const { approvals } = await import("@/lib/approvals");
    const draft = { id: "P-002", name: "Backup policy", status: "Draft" }, published = { id: "P-001", name: "Access policy", status: "Approved" };
    const full: Record<string, unknown> = {
      frameworks: { library: [{ id: "iso", name: "ISO 27001" }], custom: [], state: {} }, controls: { controls: [{ id: "GOV-1", title: "Policy set" }], tests: [], approvals: [] }, policies: { policies: [published, draft], approvals: [{ id: "EA-1", kind: "policy.emergency", status: "Pending" }] },
      me: { published: [published] }, people: { people: [{ name: "Owen Hart" }], approvals: [] }, evidence: { evidence: [{ id: "EV-1", name: "Board minutes" }], approvals: [] }, commitments: { commitments: [{ id: "C-1", name: "Uptime" }], terms: [], incident: {}, incidents: [] },
      ai: { systems: [{ id: "AI-01", name: "Triage" }], shadow: [], approvals: [] }, auditlog: { entries: [{ seq: 1, action: "member.suspended", target: "Ana Silva" }], ropaApprovals: [] }, actionable: { tasks: [], acks: 0 },
      risk: { risks: [], parties: [], snapshots: [], approvals: [] }, issues: { issues: [], approvals: [] }, vendors: { vendors: [], requests: [], approvals: [], contacts: [], questionnaires: [] } };
    const analyst = ["overview", "me", "actionable", "risk", "issues", "controls", "evidence", "vendors"];
    const answer = (ended: boolean) => (url: string) => { const m = url.split("/ws/data/")[1]; return ended && m && m !== "evidence-requests" && !analyst.includes(m) ? { status: 403, json: { error: "Not permitted." } } : { status: 200, json: full[m] ?? {} }; };
    store.appStore.set({ role: "analyst", signedIn: true, company: { ref: "acme-eu", name: "Acme" } });
    try {
      setDutyMods(AUDITOR_READ_MODS); reply = answer(false); await ws.loadWorkspace();
      expect(DATA.policies).toHaveLength(2); expect(DATA.people).toHaveLength(1); expect(WS_AUDIT).toHaveLength(1); expect(approvals.get().list.map((x) => x.id)).toContain("EA-1");
      // the duty ends between two reads: what was read before the first refusal is read again too
      let asked = 0; reply = (url) => { if (url.includes("/ws/data/")) asked += 1; return answer(asked > 1)(url); }; await ws.loadWorkspace();
      for (const m of ["auditlog", "people", "commitments", "ai", "policies", "frameworks"]) expect(modAllowed("analyst", "ws", m), m).toBe(false);
      expect([DATA.frameworks, DATA.people, DATA.commitments, DATA.ai, WS_AUDIT].map((x) => x.length)).toEqual([0, 0, 0, 0, 0]);
      expect(DATA.policies.map((x) => x.id)).toEqual(["P-001"]); expect(approvals.get().list.map((x) => x.id)).not.toContain("EA-1");
      expect(DATA.evidence).toHaveLength(1); expect(DATA.controls).toHaveLength(1); expect(ws.wsMeta.get().error).toBe(ws.DUTIES_CHANGED); expect(ws.wsMeta.get().loaded).not.toHaveProperty("people");
      await ws.loadWorkspace(); expect(ws.wsMeta.get().error).toBe("");
    } finally { setDutyMods([]); }
  });
  it("a module the person's role no longer opens is emptied, and the page takes the role they have now", async () => {
    const ws = await import("@/services/ws"); const { DATA } = await import("@/lib/data");
    const company = { ref: "acme-eu", name: "Acme" }; let role = "analyst";
    const opens: Record<string, string[]> = { analyst: ["overview", "me", "actionable", "risk", "issues", "controls", "evidence", "vendors"], employee: ["overview", "me", "actionable", "policies", "access", "questionnaires"] };
    const full: Record<string, unknown> = { risk: { risks: [{ id: "RK-01", title: "Ransomware", owner: "Owen Hart", status: "Open", l: 3, i: 3, rl: 2, ri: 2 }], parties: [], snapshots: [], approvals: [] }, evidence: { evidence: [{ id: "EV-1", name: "Board minutes" }], approvals: [] }, policies: { policies: [{ id: "P-001" }], approvals: [] } };
    reply = (url) => { if (url.endsWith("/auth/session")) return { status: 200, json: { roleId: role, who: "Ana Silva", company } }; const m = url.split("/ws/data/")[1]; return m && m !== "evidence-requests" && !opens[role].includes(m) ? { status: 403, json: { error: "Not permitted." } } : { status: 200, json: full[m] ?? {} }; };
    expect(await auth.confirmSession()).toBe(true); await ws.loadWorkspace(); expect(DATA.risks).toHaveLength(1); expect(DATA.evidence).toHaveLength(1);
    role = "employee"; await ws.loadWorkspace();
    expect(store.appStore.get().role).toBe("employee"); expect(DATA.risks).toHaveLength(0); expect(DATA.evidence).toHaveLength(0); expect(DATA.policies.map((x) => x.id)).toEqual(["P-001"]); expect(ws.wsMeta.get().error).not.toMatch(/Risk|Evidence Library/);
    // the role is the same and the module is still refused: its records do not stay, and the page says it could not be loaded
    reply = (url) => (url.endsWith("/auth/session") ? { status: 200, json: { roleId: role, who: "Ana Silva", company } } : url.endsWith("/ws/data/policies") ? { status: 403, json: { error: "Not permitted." } } : { status: 200, json: {} });
    await ws.loadWorkspace(); expect(DATA.policies).toHaveLength(0); expect(ws.wsMeta.get().error).toMatch(/Could not load .*Policies/);
  });
});

describe("Export permissions: every change is read again", () => {
  it("each of the five changes makes the screens read the data again once the server accepted it, and none does when it was refused", async () => {
    const exp = await import("@/services/exports"); const read = vi.spyOn(store, "bumpData");
    const five = [() => exp.decideFlag("XF-1", "refuse"), () => exp.liftFlagBlock("company", null, "Reviewed the records"), () => exp.setExportRoles("vendors", ["admin"], ""), () => exp.decideExportRequest("EX-1", "withdraw"), () => exp.setStepUpList(["people"], "")];
    for (const change of five) {
      reply = () => ({ status: 200, json: { roles: [], stepUp: [], pending: null, held: [] } }); read.mockClear(); await change(); expect(read).toHaveBeenCalledTimes(1);
      reply = () => ({ status: 403, json: { error: "Not permitted." } }); await expect(change()).rejects.toThrow("Not permitted."); expect(read).toHaveBeenCalledTimes(1);
    }
  });
});

describe("a change's reload never reuses a load that began before the change (Low batch 4b)", () => {
  it("waits for the load already under way and loads again, so the screens show the change", async () => {
    const ws = await import("@/services/ws");
    store.appStore.set({ role: "employee", signedIn: true, company: { ref: "acme-eu", name: "Acme" } }); calls.length = 0;
    let open: () => void = () => undefined; const gate = new Promise<void>((r) => { open = r; }); let held = true;
    reply = async (url) => { if (held && url.endsWith("/ws/data/actionable")) await gate; return { status: 200, json: {} }; };
    const first = ws.loadWorkspace(); // e.g. the reload after the previous change, still reading My Work's list
    await vi.waitFor(() => expect(calls.some((c) => c.url.endsWith("/ws/data/actionable"))).toBe(true));
    const change = ws.wsPost("/ws/work/owned/actions/RK-01/0/done"); // the next change, made while that load is under way
    await vi.waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    held = false; open(); await first; await change;
    const asked = calls.map((c) => `${c.method} ${c.url.replace("https://api.example.test", "")}`);
    const post = asked.indexOf("POST /ws/work/owned/actions/RK-01/0/done");
    expect(post).toBeGreaterThan(asked.indexOf("GET /ws/data/actionable"));
    expect(asked.lastIndexOf("GET /ws/data/actionable")).toBeGreaterThan(post); // read again after the change
  });
});

describe("GAP-075: no breached-password lookup from the browser in production", () => {
  it("checks nothing and sends nothing: the server sets the password and Supabase Auth runs the check", async () => {
    const svc = await import("@/services/auth"); const before = calls.length;
    expect(await svc.checkBreached("Harbour-lantern-Plum-93")).toEqual({ breached: false, checked: false });
    expect(calls.length).toBe(before); // no request to the old /auth/password/breach-range route, which the server never had
  });
});
