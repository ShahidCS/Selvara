import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATA } from "@/lib/data";
import { WS_AUDIT } from "@/lib/audit";
import { SodError } from "@/lib/sod";
import { appStore } from "@/lib/store";
import { advanceStage, findAudit, nextStage, revertStage } from "@/services/audits";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";

/* A6 (C2-11): moving an audit engagement to its next stage offers Undo. The undo goes through the service, is audited, and has the same
   permission checks as the move, plus its own: only the person who moved it, only the latest move, never out of Complete.
   Personas: admin = Jordan Avery, admin2 = Casey Morgan, auditor = Morgan Blake, employee = Priya Nair. Synthetic data only. */
const as = (role: string) => appStore.set({ role });
const logged = (action: string) => WS_AUDIT.filter((e) => e.action === action);
const snapshot = JSON.stringify(DATA.audits);
afterEach(() => { DATA.audits = JSON.parse(snapshot); as("super"); });

describe("demonstration: the audits service", () => {
  it("names the next stage, moves to it with an audit entry, and the undo moves it back with its own entry", async () => {
    as("admin");
    const a = findAudit("AUD-02")!;
    expect(nextStage(a)).toBe("Fieldwork");
    expect(await advanceStage("AUD-02")).toEqual({ stage: "Fieldwork" });
    expect(logged("audit.stage.advanced").at(-1)?.target).toBe("AUD-02 " + a.name + " → Fieldwork");
    const before = logged("audit.stage.reverted").length;
    expect(await revertStage("AUD-02", "Fieldwork")).toEqual({ stage: "Planned" });
    expect(findAudit("AUD-02")).toMatchObject({ stage: "Planned", progress: 0 });
    const e = logged("audit.stage.reverted");
    expect(e.length).toBe(before + 1);
    expect(e.at(-1)).toMatchObject({ actor: "Jordan Avery", cat: "Audit" });
    expect(e.at(-1)?.target).toMatch(/AUD-02 .*: Fieldwork → Planned \(undo by Jordan Avery\)/);
    // one undo per move
    await expect(revertStage("AUD-02", "Planned")).rejects.toBeInstanceOf(SodError);
  });

  it("refuses the undo to anyone who may not manage the audit, and changes nothing", async () => {
    as("admin"); await advanceStage("AUD-02");
    for (const role of ["auditor", "employee", "analyst", "viewer"]) {
      as(role);
      const n = WS_AUDIT.length;
      await expect(revertStage("AUD-02", "Fieldwork")).rejects.toBeInstanceOf(SodError);
      expect(WS_AUDIT.length).toBe(n);
      await expect(advanceStage("AUD-02")).rejects.toBeInstanceOf(SodError);
    }
    expect(findAudit("AUD-02")?.stage).toBe("Fieldwork");
  });

  it("only the person who moved the stage can undo it, and only the latest move", async () => {
    as("admin"); await advanceStage("AUD-02");
    as("admin2");
    await expect(revertStage("AUD-02", "Fieldwork")).rejects.toThrow(/Only the person who moved the stage/);
    await advanceStage("AUD-02"); // Casey moves it on to Reporting
    await expect(revertStage("AUD-02", "Fieldwork")).rejects.toThrow(/latest stage move/); // a stale Undo
    as("admin");
    await expect(revertStage("AUD-02", "Reporting")).rejects.toThrow(/Only the person who moved the stage/);
    as("admin2");
    expect(await revertStage("AUD-02", "Reporting")).toEqual({ stage: "Fieldwork" });
    expect(findAudit("AUD-02")?.progress).toBe(40);
  });

  it("completing asks for the reason the server asks for, and a completed engagement cannot be moved back", async () => {
    as("admin");
    const a = findAudit("AUD-05")!; a.auditorAccess = "none"; // Reporting, with an open finding
    await expect(advanceStage("AUD-05")).rejects.toThrow(/reason for closing/);
    expect(a.stage).toBe("Reporting");
    expect(await advanceStage("AUD-05", "Finding tracked as an issue")).toEqual({ stage: "Complete" });
    expect(logged("audit.stage.advanced").at(-1)?.target).toMatch(/→ Complete by Jordan Avery: Finding tracked as an issue$/);
    await expect(revertStage("AUD-05", "Complete")).rejects.toThrow(/complete and locked/);
    expect(nextStage(a)).toBeNull();
  });
});

/* Production: the same rules on the server, through `handle` as /api runs it. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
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
async function member(email: string, role: string, person: string): Promise<{ id: string; cookie: string }> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const auditOf = async (cookie: string, id: string) => ((await call("GET", "ws/data/audits", {}, cookie)).body as { audits: { id: string; stage: string; progress: number }[] }).audits.find((a) => a.id === id);

describe("production: the undo route", () => {
  it("moves back the latest move by the same manager, audited; refuses others, stale and completed ones", async () => {
    const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
    const casey = await member("casey@acme.example", "admin", "Casey Morgan");
    const ana = await member("ana@acme.example", "analyst", "Ana Silva");
    const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
    const { id } = (await call("POST", "ws/audits", { name: "Internal GDPR review" }, jordan.cookie)).body as { id: string };
    expect((await call("POST", `ws/audits/${id}/stage/undo`, { from: "Planned" }, jordan.cookie)).status).toBe(400); // nothing to undo
    expect((await call("POST", `ws/audits/${id}/advance`, {}, jordan.cookie)).body).toEqual({ ok: true, stage: "Fieldwork" });
    // the same permission check as advancing: an analyst and an auditor are refused, and nothing changes
    expect((await call("POST", `ws/audits/${id}/stage/undo`, { from: "Fieldwork" }, ana.cookie)).status).toBe(403);
    expect((await call("POST", `ws/audits/${id}/stage/undo`, { from: "Fieldwork" }, mo.cookie)).status).toBe(403);
    // another admin cannot undo Jordan's move
    expect((await call("POST", `ws/audits/${id}/stage/undo`, { from: "Fieldwork" }, casey.cookie)).body).toEqual({ error: "Only the person who moved the stage can undo it." });
    expect((await auditOf(jordan.cookie, id))?.stage).toBe("Fieldwork");
    expect(log("audit.stage.reverted")).toHaveLength(0);
    // a stale Undo (the stage moved on since) is refused
    expect((await call("POST", `ws/audits/${id}/stage/undo`, { from: "Reporting" }, jordan.cookie)).status).toBe(400);
    expect((await call("POST", `ws/audits/${id}/stage/undo`, { from: "Fieldwork" }, jordan.cookie)).body).toEqual({ ok: true, stage: "Planned" });
    expect((await auditOf(jordan.cookie, id))).toMatchObject({ stage: "Planned", progress: 0 });
    expect(log("audit.stage.reverted")).toHaveLength(1);
    expect(log("audit.stage.reverted")[0].target).toMatch(/: Fieldwork → Planned \(undo by Jordan Avery\)$/);
    expect((await call("POST", `ws/audits/${id}/stage/undo`, { from: "Planned" }, jordan.cookie)).status).toBe(400); // once only
    // never back to Planned while an auditor has access; a completed engagement stays locked
    await call("POST", `ws/audits/${id}/advance`, {}, jordan.cookie);
    expect((await call("POST", `ws/audits/${id}/auditor-access`, { auditorId: mo.id, until: new Date(clock + 10 * 86400_000).toISOString().slice(0, 10) }, jordan.cookie)).status).toBe(200);
    expect((await call("POST", `ws/audits/${id}/stage/undo`, { from: "Fieldwork" }, jordan.cookie)).body).toEqual({ error: "Auditor access is live, so the engagement stays in Fieldwork. End the access first." });
    const { id: id2 } = (await call("POST", "ws/audits", { name: "SOC 2 readiness" }, jordan.cookie)).body as { id: string };
    for (let i = 0; i < 3; i++) await call("POST", `ws/audits/${id2}/advance`, {}, jordan.cookie);
    expect((await auditOf(jordan.cookie, id2))?.stage).toBe("Complete");
    expect((await call("POST", `ws/audits/${id2}/stage/undo`, { from: "Complete" }, jordan.cookie)).body).toEqual({ error: "This engagement is complete and locked." });
    // the auditor never sees who moved a stage (no internal user ids)
    expect(JSON.stringify((await call("GET", "ws/data/audits", {}, mo.cookie)).body)).not.toContain(jordan.id);
  });
});
