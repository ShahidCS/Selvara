import { beforeEach, describe, expect, it } from "vitest";
import { recordTitleBlock } from "@/lib/rulesWs";

/* Low findings, batch 2: exports and reads stay in scope. GAP-001 (no board pack for an External Auditor), GAP-004 (a gap report's audit
   entry is computed by the server), GAP-008 (export entries respect an auditor's scope), GAP-022 (risk snapshots through Audits are for
   Company Admins, as in Risk). GAP-019 is documented, not changed. Synthetic people and companies only. */
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { appStore } from "@/lib/store";
import { SNAPSHOT_READ } from "@/lib/rulesWs";
import { whyCannotReadSnapshot } from "@/services/audits";
import FW_REQS from "@/data/frameworkReqs.json";

const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ACME = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ACME = dir.addCompany("acme-eu", "Acme Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws: new MemoryWsStore(store), files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
const call = (method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> => {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {}, headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  return handle(d, r);
};
const body = <T,>(r: Res) => r.body as T;
const log = (action: string) => store.auditLog.filter((x) => x.action === action);
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
async function code(email: string) {
  const step = Math.floor(clock / 30_000); if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(auth.secretOf(email)!, clock);
}
async function member(email: string, role: string, person: string) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
/** A company with an admin, an owner, an analyst and an External Auditor with live access to an ISO 27001 engagement that shares GOV-1 only. */
async function company() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva");
  const mo = await member("morgan@auditfirm.example", "auditor", "Morgan Blake");
  await call("POST", "ws/controls/adopt", { ids: ["GOV-1", "IAM-1"] }, jordan.cookie);
  const aud = body<{ id: string }>(await call("POST", "ws/audits", { name: "ISO 27001 surveillance", fw: "ISO 27001" }, jordan.cookie)).id;
  expect((await call("POST", `ws/audits/${aud}/auditor-access`, { auditorId: mo.id, until: day(30) }, jordan.cookie)).status).toBe(200);
  expect((await call("POST", `ws/audits/${aud}/shared`, { kind: "controls", id: "GOV-1", on: true }, jordan.cookie)).status).toBeLessThan(300);
  return { jordan, owen, ana, mo, aud };
}
/** Sets a control's status as its tests and evidence would (the stand-in store, as an integration's sync writes a test in e2e). */
const setStatus = (who: { id: string }, id: string, status: string) =>
  d.ws.tx({ id: who.id, name: "Jordan Avery", role: "admin", tenantId: ACME, ip: "198.51.100.7" }, clock, async (t) => {
    const r = (await t.get<Record<string, unknown>>("control", id))!; await t.update("control", id, { ...r.data, status }, r.version);
  });

describe("GAP-001: the board pack is not recorded for an External Auditor", () => {
  it("an auditor is refused with the reason and nothing is recorded; the roles whose Overview offers the pack still record it", async () => {
    const { ana, mo } = await company();
    const r = await call("POST", "ws/overview/board-pack", {}, mo.cookie);
    expect([r.status, body<{ error: string }>(r).error]).toEqual([403, "Not permitted: exporting the board pack requires admin or owner or analyst or employee."]);
    expect(log("overview.boardpack.exported")).toHaveLength(0);
    expect((await call("POST", "ws/overview/board-pack", {}, ana.cookie)).status).toBe(200);
    expect(log("overview.boardpack.exported")).toHaveLength(1);
  });
});

describe("control titles", () => {
  it("a custom control's title over 80 characters is refused, never cut short; 80 is accepted", async () => {
    const { jordan } = await company();
    const long = await call("POST", "ws/controls", { title: "x".repeat(81), domain: "Governance", ownerId: jordan.id }, jordan.cookie);
    expect([long.status, body<{ error: string }>(long).error]).toEqual([400, "Control title: 80 characters at most (this one has 81)."]);
    expect((await call("POST", "ws/controls", { title: "x".repeat(80), domain: "Governance", ownerId: jordan.id }, jordan.cookie)).status).toBeLessThan(300);
  });
});

describe("record titles", () => {
  it("a new issue title over 80 characters is refused; a longer title already on a record stays until it is changed", async () => {
    const { jordan } = await company();
    const r = await call("POST", "ws/issues", { title: "y".repeat(81) }, jordan.cookie);
    expect([r.status, body<{ error: string }>(r).error]).toEqual([400, "Issue title: 80 characters at most (this one has 81)."]);
    const old = "z".repeat(120);
    expect(recordTitleBlock("Policy name", old, old)).toBeNull(); // unchanged: the record's other fields can still be edited
    expect(recordTitleBlock("Policy name", old + "!", old)).toBe("Policy name: 80 characters at most (this one has 121).");
    expect(recordTitleBlock("Policy name", "x".repeat(80))).toBeNull();
  });
});

describe("GAP-004 and GAP-008: export entries come from the server's records, within the person's scope", () => {
  const reqs = (FW_REQS as unknown as Record<string, { r: string[][] }>).iso27001.r.map((r) => r[0]);
  async function mapped() {
    const t = await company();
    for (const [ctrl, req] of [["GOV-1", reqs[0]], ["IAM-1", reqs[1]]]) {
      expect((await call("POST", `ws/frameworks/iso27001/requirements/${encodeURIComponent(req)}/map`, { control: ctrl, on: true }, t.jordan.cookie)).status).toBeLessThan(300);
      await setStatus(t.jordan, ctrl, "Pass");
    }
    const lib = body<{ library: { id: string; name: string }[] }>(await call("GET", "ws/data/frameworks", {}, t.jordan.cookie)).library;
    return { ...t, name: lib.find((f) => f.id === "iso27001")!.name };
  }
  /** ISO 27001's open gaps as the server-built requirements export gives them to the same person (the list routes read as them). */
  async function notMet(cookie: string) {
    const r = await call("POST", "ws/exports/framework-requirements", { filter: { filters: { fw: "iso27001" } }, format: "json" }, cookie); expect(r.status).toBe(200);
    const rows = JSON.parse(new TextDecoder().decode(r.bytes!)) as Record<string, string>[]; expect(rows).toHaveLength(reqs.length);
    return rows.filter((x) => ["Not met", "Partially met", "Not assessed"].includes(x.Status)).length;
  }
  it("GAP-004: the gap count and name are the server's, whatever the browser sends; an unknown framework is refused", async () => {
    const { jordan, name } = await mapped();
    expect((await call("POST", "ws/exports", { action: "framework.gap.exported", fw: "iso27001", target: "Anything, 0 gaps" }, jordan.cookie)).status).toBe(200);
    const gaps = await notMet(jordan.cookie); expect(gaps).toBeLessThanOrEqual(reqs.length - 2); // at least the two mapped above are Met
    expect(log("framework.gap.exported").map((x) => x.target)).toEqual([`${name}, ${gaps} gaps; ${gaps} rows; data: Frameworks`]);
    const bad = await call("POST", "ws/exports", { action: "framework.gap.exported", fw: "no-such-framework" }, jordan.cookie);
    expect([bad.status, body<{ error: string }>(bad).error]).toEqual([404, "Framework not found."]);
    expect((await call("POST", "ws/exports", { action: "framework.gap.exported", target: `${name}, 3 gaps` }, jordan.cookie)).status).toBe(404); // text alone is not accepted
    expect(log("framework.gap.exported")).toHaveLength(1);
  });
  it("the gap report needs the company's export permission for Frameworks: a role without it is refused and nothing is recorded", async () => {
    const { jordan, owen } = await mapped();
    expect((await call("POST", "ws/export-settings", { module: "frameworks", roles: ["admin", "auditor"] }, jordan.cookie)).status).toBe(200); // the owner loses it
    const r = await call("POST", "ws/exports", { action: "framework.gap.exported", fw: "iso27001" }, owen.cookie);
    expect(r.status).toBe(403); expect(body<{ error: string }>(r).error).toBe("This report holds data from Frameworks, which you don't have permission to export. A company admin decides who may export (Team & Rules › Export permissions).");
    expect(log("framework.gap.exported")).toHaveLength(0);
    expect((await call("POST", "ws/exports", { action: "framework.gap.exported", fw: "iso27001" }, jordan.cookie)).status).toBe(200); // the company admin keeps it
  });
  it("GAP-004: an External Auditor's gap count uses only the controls shared with them; a framework outside their scope answers as a missing one", async () => {
    const { jordan, mo, name } = await mapped();
    expect((await call("POST", "ws/exports", { action: "framework.gap.exported", fw: "iso27001" }, mo.cookie)).status).toBe(200);
    const gaps = await notMet(mo.cookie); expect(gaps).toBeGreaterThan(await notMet(jordan.cookie)); // IAM-1 is not shared with them
    expect(log("framework.gap.exported").map((x) => x.target)).toEqual([`${name}, ${gaps} gaps; ${gaps} rows; data: Frameworks`]);
    const out = await call("POST", "ws/exports", { action: "framework.gap.exported", fw: "soc2" }, mo.cookie);
    const none = await call("POST", "ws/exports", { action: "framework.gap.exported", fw: "no-such-framework" }, mo.cookie);
    expect([out.status, out.body]).toEqual([none.status, none.body]); expect(out.status).toBe(404);
  });
  it("GAP-008: an External Auditor's SoA and matrix count the shared controls; a workpaper for a control outside their scope answers as a missing one", async () => {
    const { jordan, mo } = await mapped();
    await call("POST", "ws/exports", { action: "controls.soa.exported" }, mo.cookie);
    await call("POST", "ws/exports", { action: "controls.matrix.exported" }, mo.cookie);
    await call("POST", "ws/exports", { action: "controls.soa.exported" }, jordan.cookie);
    expect(log("controls.soa.exported").map((x) => x.target)).toEqual(["1 controls; 1 row; data: Controls", "2 controls; 2 rows; data: Controls"]);
    expect(log("controls.matrix.exported").map((x) => x.target)).toEqual(["1 controls; 1 row; data: Controls"]);
    const hidden = await call("POST", "ws/exports", { action: "control.workpaper.exported", target: "IAM-1" }, mo.cookie);
    const none = await call("POST", "ws/exports", { action: "control.workpaper.exported", target: "NOPE-1" }, mo.cookie);
    expect([hidden.status, hidden.body]).toEqual([none.status, none.body]); expect([hidden.status, body<{ error: string }>(hidden).error]).toEqual([404, "Control not found."]);
    expect((await call("POST", "ws/exports", { action: "control.workpaper.exported", target: "GOV-1" }, mo.cookie)).status).toBe(200);
    expect((await call("POST", "ws/exports", { action: "control.workpaper.exported", target: "IAM-1" }, jordan.cookie)).status).toBe(200);
    expect(log("control.workpaper.exported").map((x) => x.target)).toEqual(["GOV-1; 1 row; data: Controls", "IAM-1; 1 row; data: Controls"]);
  });
});

describe("GAP-022: a risk register snapshot is read by Company Admins only, through Risk and through Audits alike", () => {
  it("an Owner is refused on both routes with the same reason, and nothing is recorded; an admin and the engagement's auditor still read it", async () => {
    const { jordan, owen, mo, aud } = await company();
    await call("POST", "ws/risks", { title: "Ransomware", ownerId: owen.id }, jordan.cookie);
    expect((await call("POST", "ws/risks/snapshots", { scope: "all" }, jordan.cookie)).status).toBe(200);
    const sid = body<{ snapshots: { id: string }[] }>(await call("GET", "ws/data/risk", {}, jordan.cookie)).snapshots[0].id;
    expect((await call("POST", `ws/audits/${aud}/snapshots`, { snapshotId: sid }, owen.cookie)).status).toBe(200); // an Owner still shares it
    const why = `Not permitted: ${SNAPSHOT_READ} requires admin.`;
    for (const path of [`ws/audits/${aud}/snapshots/${sid}`, `ws/risks/snapshots/${sid}`]) {
      const r = await call("GET", path, {}, owen.cookie); expect([r.status, body<{ error: string }>(r).error]).toEqual([403, why]);
    }
    expect(log("risk.register.snapshot.downloaded")).toHaveLength(0);
    const admin = body<{ byId: string; content: unknown[] }>(await call("GET", `ws/audits/${aud}/snapshots/${sid}`, {}, jordan.cookie));
    expect(admin.byId).toBe(jordan.id); expect(admin.content).toHaveLength(1);
    const auditor = body<{ byId: string; content: unknown[] }>(await call("GET", `ws/audits/${aud}/snapshots/${sid}`, {}, mo.cookie));
    expect(auditor.byId).toBe(""); expect(auditor.content).toHaveLength(1); // names, never member ids
    expect(log("risk.register.snapshot.downloaded")).toHaveLength(2);
  });
  it("the Audits screen's Download says why for anyone but a Company Admin or the engagement's auditor", () => {
    appStore.set({ role: "owner" }); expect(whyCannotReadSnapshot()).toBe("Not permitted: reading a register snapshot requires admin.");
    appStore.set({ role: "admin" }); expect(whyCannotReadSnapshot()).toBeNull();
    appStore.set({ role: "auditor" }); expect(whyCannotReadSnapshot()).toBeNull();
  });
});
