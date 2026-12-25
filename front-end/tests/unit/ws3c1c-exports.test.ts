import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE, type Req, type Res } from "@/server/core";
import { handle } from "./confirmedHandle";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore, WS_LIST_LIMIT } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { EXPORT_TOO_LARGE, EXPORT_UNBLOCK_KIND, exportListTooLongMsg } from "@/lib/exportPolicy";
import { EXPORT_DATASETS } from "@/lib/exportDatasets";
import { EXPORT_FLAGGED, OWN_FLAG, allowanceCovers, exportFilterKey, findSecretCells, flagBlocksOf, rowRef, type ExportFlag } from "@/lib/exportFlags";
import { secretKindOf } from "@/lib/secretPatterns";
import { SERVER_KINDS } from "@/lib/rulesWs";
import { SERVER_ROUTES } from "@/services/sodApprovals";

/* Phase 3c-1c (owner decisions 1 and 4): a table export holding a value that looks like a secret is refused and flagged for a company admin's
   review (allow once, refuse, block this person, block for the whole company; lifting a block needs a second company admin), and (paging
   phase 2b, which replaced phase 3c-1c's "cut" file) an export whose rows come from a list longer than the store returns is refused and the
   refusal audited, never a file with part of the rows. Through `handle`, as /api runs it, against the in-memory stand-ins.
   Synthetic people and companies only; the secret-shaped values are built at run time and are not real. */
const ORIGIN = "https://app.example.test"; const PW = "Lantern-orbit-Quince-71";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = "";
const used = new Map<string, number>();
const warned: string[] = [];
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); warned.length = 0; seen.length = 0; auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("northwind", "Northwind Payments");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => { warned.push(a.map(String).join(" ")); }); // the security events (logSecurityEvent)
});
afterEach(() => { vi.restoreAllMocks(); });
async function call(method: string, path: string, body: Record<string, unknown> = {}, cookie?: string): Promise<Res> {
  const r: Req = { method, path: path.split("/").filter(Boolean), body, ip: "198.51.100.7", cookies: cookie ? { [COOKIE]: cookie } : {},
    headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": "Mozilla/5.0 Chrome/140" } };
  const res = await handle(d, r); seen.push(res.bytes ? new TextDecoder().decode(res.bytes) : JSON.stringify(res.body ?? null)); return res;
}
const seen: string[] = []; // every answer, to scan for a leaked value
async function code(email: string) {
  const secret = auth.secretOf(email)!; const step = Math.floor(clock / 30_000);
  if ((used.get(email) ?? -1) >= step) clock = (step + 1) * 30_000 + 1_000;
  used.set(email, Math.floor(clock / 30_000)); return totpAt(secret, clock);
}
interface Who { id: string; name: string; email: string; cookie: string }
async function login(w: Omit<Who, "cookie">): Promise<Who> {
  const st = await call("POST", "auth/sign-in", { email: w.email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(w.email) });
  return { ...w, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
async function member(email: string, role: string, person: string): Promise<Who> {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(ACME, id, role);
  return login({ id, name: person, email });
}
async function team() {
  const jordan = await member("jordan@northwind.example", "admin", "Jordan Avery");
  const casey = await member("casey@northwind.example", "admin", "Casey Morgan");
  const owen = await member("owen@northwind.example", "owner", "Owen Hart");
  const ana = await member("ana@northwind.example", "analyst", "Ana Silva");
  return { jordan, casey, owen, ana };
}
const body = <T,>(r: Res) => r.body as T;
const csv = (r: Res) => new TextDecoder().decode(r.bytes!);
const logged = (action: string) => store.auditLog.filter((x) => x.action === action);
const exp = (who: Who, extra: Record<string, unknown> = {}, dataset = "commitments") => call("POST", `ws/exports/${dataset}`, extra, who.cookie);
const decide = (who: Who, id: string, decision: string, note?: string) => call("POST", `ws/export-flags/${id}/${decision}`, note ? { note } : {}, who.cookie);
const flags = () => [...ws.rows.values()].filter((r) => r.kind === "export-flag" && r.tenantId === ACME).map((r) => r.data as ExportFlag);
const flag = (id: string) => flags().find((f) => f.id === id)!;
const noticesOf = (who: Who) => store.notices.filter((n) => n.userId === who.id);
const tasksOf = async (who: Who) => body<{ tasks: { id: string; kind: string; title: string; decision: boolean; path: string | null }[]; counts: { decisions: number } }>(await call("GET", "ws/data/actionable", {}, who.cookie));
const settings = async (who: Who) => body<{ flags: { id: string; status: string; mine: boolean; count: number; locations: { column: string; record: string }[] }[]; blocks: { company: unknown; people: { id: string; name: string; liftPending: boolean }[] }; requests: { id: string; kind: string; status: string }[] }>(await call("GET", "ws/export-settings", {}, who.cookie));

// synthetic secret-shaped values, built at run time (the shapes the repo's tests already use)
const KEY = ["sk", "live", "Q1w2E3r4T5y6U7i8"].join("_");
const AWS = ["AKIA", "Q3ZT5EXMPL7KEY2A"].join("");
const PASS = ["pass", "word: hunter22x"].join("");
async function seed(t: Awaited<ReturnType<typeof team>>) {
  const add = async (name: string, detail: string) => { const r = await call("POST", "ws/commitments", { name, detail }, t.jordan.cookie); expect(r.status).toBe(200); return body<{ id: string }>(r).id; };
  const a = await add("Payments processor", `Rotate key ${KEY} yearly`);
  const b = await add("Cloud hosting", `Notify within 48 hours; ${AWS}`);
  const c = await add("Helpdesk tool", "Notify within 72 hours");
  return { a, b, c };
}
/** Nothing secret-shaped anywhere the server kept or answered (records, audit entries, notices, security events, JSON answers). */
function noValueAnywhere(extra: string[] = []) {
  const kept = [
    ...[...ws.rows.values()].filter((r) => r.kind !== "commitment").map((r) => JSON.stringify(r.data)), // the commitments are where the values live
    ...store.auditLog.map((e) => JSON.stringify(e)), ...store.notices.map((n) => JSON.stringify(n)), ...warned, ...extra,
  ];
  for (const s of kept) for (const v of [KEY, AWS, "hunter22x", KEY.slice(0, 14)]) expect(s, s.slice(0, 160)).not.toContain(v);
}

describe("the detection (lib/secretPatterns.ts, lib/exportFlags.ts)", () => {
  it("finds access keys, payment keys, tokens and passwords written into text; reports the column and the record, never the value", () => {
    for (const v of [KEY, AWS, PASS, `Bearer ${["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "c2lnbmF0dXJlLXZhbHVl"].join(".")}`, ["otpauth:", "", "totp/x"].join("/")]) expect(secretKindOf(v), v.slice(0, 6)).not.toBeNull();
    for (const v of ["Notify within 48 hours", "ISO 27001 surveillance", "CM-12", "Owner: Owen Hart", 12345, null]) expect(secretKindOf(v as string)).toBeNull();
    const ds = EXPORT_DATASETS.commitments; const rows = [{ id: "CM-1", name: "A", detail: KEY, status: "OK" }, { id: KEY, name: PASS, detail: "x", status: "OK" }];
    const cells = rows.map((r) => Object.fromEntries(ds.columns.map((c) => [c.header, c.value(r)])));
    const f = findSecretCells(ds.columns, rows, cells);
    expect(f.count).toBe(3); expect(f.locations).toEqual([{ column: "Detail", record: "CM-1" }, { column: "ID", record: "row 2" }, { column: "Commitment", record: "row 2" }]); // a secret-shaped id is never the reference
    expect(JSON.stringify(f)).not.toContain(KEY.slice(0, 12));
    expect(rowRef({ fw: "iso27001", ref: "A.5.1" }, 4)).toBe("iso27001 A.5.1"); expect(rowRef({}, 4)).toBe("row 5");
    expect(exportFilterKey({ q: " x ", filters: { b: "2", a: "1", c: "" } })).toBe(exportFilterKey({ filters: { a: "1", b: "2" }, q: "x", tab: null }));
    expect(exportFilterKey({})).not.toBe(exportFilterKey({ filters: { status: "Review" } }));
    expect(flagBlocksOf("nonsense")).toEqual({ company: null, people: {} });
    const allowed: ExportFlag = { id: "EXF-1", requesterId: "u1", requesterName: "A", dataset: "commitments", datasetLabel: "Commitments", filter: {}, filterKey: exportFilterKey({}), count: 1, locations: [{ column: "Detail", record: "CM-1" }], createdAt: 0, status: "Allowed", allowedUntil: 100 };
    expect(allowanceCovers(allowed, "u1", "commitments", exportFilterKey({}), { count: 1, locations: [{ column: "Detail", record: "CM-1" }] }, 50)).toBe(true);
    expect(allowanceCovers(allowed, "u1", "commitments", exportFilterKey({}), { count: 1, locations: [{ column: "Detail", record: "CM-2" }] }, 50)).toBe(false); // a value the admin did not see
    expect(allowanceCovers(allowed, "u1", "commitments", exportFilterKey({}), { count: 1, locations: [{ column: "Detail", record: "CM-1" }] }, 100)).toBe(false); // ran out
    expect(allowanceCovers(allowed, "u2", "commitments", exportFilterKey({}), { count: 1, locations: [{ column: "Detail", record: "CM-1" }] }, 50)).toBe(false); // someone else
  });

  it("the unblock kind is a server four-eyes kind in both registries; a list longer than the store returns is explained", () => {
    expect(SERVER_KINDS).toContain(EXPORT_UNBLOCK_KIND); expect(SERVER_ROUTES[EXPORT_UNBLOCK_KIND]).toBe("/ws/four-eyes");
    expect(exportListTooLongMsg(WS_LIST_LIMIT)).toBe("This table holds more than 5,000 records, more than its export can read at once yet, so no file was made rather than an incomplete one. Contact your Selvara administrator.");
  });
});

describe("flagged exports (phase 3c-1c, owner decision 1)", () => {
  it("refuses an export holding secret-looking values: how many and where, never the values; a review record, audited; admins told and given a task, the requester not", async () => {
    const t = await team(); const { jordan, casey, owen } = t; const { a, b } = await seed(t);
    const r = await exp(owen);
    expect(r.status).toBe(403); expect(r.bytes).toBeUndefined();
    const e = body<{ error: string; code: string; flag: { id: string; status: string; count: number; locations: { column: string; record: string }[] } }>(r);
    expect(e.code).toBe(EXPORT_FLAGGED); expect(e.flag).toMatchObject({ id: "EXF-001", status: "Pending", count: 2 });
    expect(e.flag.locations).toEqual(expect.arrayContaining([{ column: "Detail", record: a }, { column: "Detail", record: b }]));
    expect(e.error).toMatch(/^Export refused: 2 values look like a secret \(Detail in CM-\d; Detail in CM-\d\)\. Company admins have been asked to review it/);
    expect(flag("EXF-001")).toMatchObject({ requesterId: owen.id, requesterName: "Owen Hart", dataset: "commitments", filter: {}, count: 2, status: "Pending", createdAt: clock });
    expect(logged("export.secret.flagged").at(-1)).toMatchObject({ actorId: owen.id, tenantId: ACME, cat: "Security", recordKind: "export-flag", recordId: "EXF-001", at: clock,
      target: expect.stringMatching(/^EXF-001: Commitments by Owen Hart; 2 secret-looking values in Detail in CM-\d; Detail in CM-\d; filters: none; refused, waiting for a company admin's review$/) });
    expect(logged("data.exported")).toHaveLength(0); // no file was made
    expect(warned.some((w) => w.includes("export.secret.flagged"))).toBe(true);
    for (const admin of [jordan, casey]) expect(noticesOf(admin).at(-1)).toMatchObject({ link: "/ws/team/exports", text: expect.stringMatching(/^Review EXF-001: Owen Hart's Commitments export was refused/) });
    expect(noticesOf(owen).filter((n) => /export/i.test(n.text))).toHaveLength(0); // (account notices from the sign-in aside)
    for (const admin of [jordan, casey]) {
      const w = await tasksOf(admin); const mine = w.tasks.filter((x) => x.id === "export-flag:EXF-001");
      expect(mine).toEqual([expect.objectContaining({ kind: "approval", decision: true, path: "/ws/team/exports", title: "Review flagged export EXF-001: Commitments" })]); // once: no double count
    }
    expect((await tasksOf(owen)).tasks.some((x) => x.id.startsWith("export-flag:"))).toBe(false);
    // the requester, a company admin: their own flag is no task for them, and everyone else's is
    const r2 = await exp(jordan); expect(body<{ flag: { id: string } }>(r2).flag.id).toBe("EXF-002");
    expect((await tasksOf(jordan)).tasks.map((x) => x.id).filter((x) => x.startsWith("export-flag:"))).toEqual(["export-flag:EXF-001"]);
    expect((await tasksOf(casey)).tasks.map((x) => x.id).filter((x) => x.startsWith("export-flag:")).sort()).toEqual(["export-flag:EXF-001", "export-flag:EXF-002"]);
    expect(noticesOf(jordan).some((n) => n.text.includes("EXF-002"))).toBe(false); // the requester is answered, not notified
    // Team & Rules lists them for company admins (no values)
    const s = await settings(casey); expect(s.flags.map((f) => [f.id, f.status, f.mine])).toEqual([["EXF-002", "Pending", false], ["EXF-001", "Pending", false]]);
    expect((await settings(jordan)).flags.find((f) => f.id === "EXF-002")!.mine).toBe(true);
    noValueAnywhere(seen);
  });

  it("a credential-named column is left empty and is not a flag; an export without secret-looking values goes through", async () => {
    const t = await team(); const { owen } = t; await seed(t);
    const ds = EXPORT_DATASETS.commitments; const cols = ds.columns;
    ds.columns = [cols[0], cols[1], { header: "Token", value: (c) => c.detail }, cols[3]]; // a column named like a credential, holding the values
    try {
      const r = await exp(owen); expect(r.status).toBe(200);
      const lines = csv(r).split("\r\n"); expect(lines[0]).toBe('"ID","Commitment","Token","Status"');
      expect(lines.slice(1).every((l) => l.split(",")[2] === '""')).toBe(true); expect(csv(r)).not.toContain(KEY);
      expect(flags()).toHaveLength(0); expect(logged("export.secret.flagged")).toHaveLength(0);
    } finally { ds.columns = cols; }
    const ok = await exp(owen, { filter: { q: "Helpdesk" } }); expect(ok.status).toBe(200); expect(csv(ok)).toContain("Helpdesk tool");
    expect(flags()).toHaveLength(0);
  });

  it("a search or filter that looks like a secret is refused before anything is kept", async () => {
    const t = await team(); await seed(t);
    const r = await exp(t.owen, { filter: { q: KEY } }); expect(r.status).toBe(400); expect(body<{ error: string }>(r).error).toMatch(/looks like a secret/);
    expect(flags()).toHaveLength(0); noValueAnywhere();
  });

  it("only a company admin other than the requester decides: the requester (even an admin), owners and analysts cannot", async () => {
    const t = await team(); const { jordan, casey, owen, ana } = t; await seed(t);
    await exp(jordan); // EXF-001, asked by a company admin
    const own = await decide(jordan, "EXF-001", "allow"); expect(own.status).toBe(403); expect(body<{ error: string }>(own).error).toBe(OWN_FLAG);
    for (const k of ["refuse", "block-person", "block-company"]) expect((await decide(jordan, "EXF-001", k)).status).toBe(403);
    for (const who of [owen, ana]) expect((await decide(who, "EXF-001", "allow")).status).toBe(403);
    expect((await decide(casey, "EXF-001", "nonsense")).status).toBe(404); expect((await decide(casey, "EXF-999", "allow")).status).toBe(404);
    expect(flag("EXF-001").status).toBe("Pending"); expect(logged("export.secret.allowed")).toHaveLength(0);
    expect((await decide(casey, "EXF-001", "refuse", "Remove the key from the record")).status).toBe(200);
    expect(flag("EXF-001")).toMatchObject({ status: "Refused", decidedBy: "Casey Morgan", decidedById: casey.id, note: "Remove the key from the record" });
    expect(logged("export.secret.refused").at(-1)).toMatchObject({ actorId: casey.id, cat: "Security", recordKind: "export-flag", recordId: "EXF-001", changes: { status: { from: "Pending", to: "Refused" } } });
    expect(noticesOf(jordan).at(-1)!.text).toMatch(/^Casey Morgan refused your Commitments export \(EXF-001\)/);
    expect((await decide(casey, "EXF-001", "allow")).status).toBe(400); // decided already
    expect(body<{ code: string }>(await exp(jordan)).code).toBe(EXPORT_FLAGGED); // still refused: a new flag
    expect((await tasksOf(casey)).tasks.map((x) => x.id)).toContain("export-flag:EXF-002");
    noValueAnywhere(seen);
  });

  it("allow once: the same export (dataset and filters) runs once within 24 hours with the values; then refused again; other filters refused; an unused allowance expires", async () => {
    const t = await team(); const { jordan, casey, owen } = t; await seed(t);
    await exp(owen); // EXF-001, no filters
    expect((await decide(jordan, "EXF-001", "allow", "Needed for the vendor audit")).status).toBe(200);
    expect(flag("EXF-001")).toMatchObject({ status: "Allowed", decidedBy: "Jordan Avery", allowedUntil: clock + 24 * 3600_000 });
    expect(logged("export.secret.allowed").at(-1)).toMatchObject({ actorId: jordan.id, recordId: "EXF-001", changes: { status: { from: "Pending", to: "Allowed" } } });
    expect(noticesOf(owen).at(-1)).toMatchObject({ text: expect.stringMatching(/^Jordan Avery allowed your Commitments export once \(EXF-001\)\. Run the same export with the same filters before /), link: "/ws/commitments" });
    expect((await tasksOf(casey)).tasks.some((x) => x.id === "export-flag:EXF-001")).toBe(false); // decided: no task left
    // a different filter is another export: refused and flagged
    const other = await exp(owen, { filter: { filters: { status: "Review" } } }); expect(body<{ code: string; flag: { id: string } }>(other)).toMatchObject({ code: EXPORT_FLAGGED, flag: { id: "EXF-002" } });
    expect(flag("EXF-001").status).toBe("Allowed");
    // the same export, by someone else: refused
    expect(body<{ code: string }>(await exp(jordan)).code).toBe(EXPORT_FLAGGED);
    // the same export by the requester: once, with the values as they are
    clock += 3600_000; const owen2 = await login(owen);
    const r = await exp(owen2); expect(r.status).toBe(200); expect(csv(r)).toContain(KEY); expect(csv(r)).toContain(AWS);
    expect(flag("EXF-001")).toMatchObject({ status: "Used", usedAt: clock });
    expect(logged("export.secret.used").at(-1)).toMatchObject({ actorId: owen.id, cat: "Security", recordId: "EXF-001", changes: { status: { from: "Allowed", to: "Used" } } });
    expect(logged("data.exported").at(-1)).toMatchObject({ actorId: owen.id, cat: "Security", target: expect.stringMatching(/; 2 secret-looking values included as allowed once \(EXF-001\)$/) });
    const again = await exp(owen2); expect(again.status).toBe(403); expect(body<{ flag: { id: string; status: string } }>(again).flag).toMatchObject({ status: "Pending" }); // used up
    // an allowance not used within 24 hours expires
    const id = body<{ flag: { id: string } }>(again).flag.id;
    expect((await decide(await login(casey), id, "allow")).status).toBe(200); // (a fresh session: an hour passed)
    clock += 25 * 3600_000; const owen3 = await login(owen);
    const late = await exp(owen3); expect(late.status).toBe(403);
    expect(flag(id).status).toBe("Expired"); expect(logged("export.secret.expired").at(-1)).toMatchObject({ actor: "System", recordId: id });
    noValueAnywhere(seen.filter((s) => !s.startsWith('"ID"'))); // the allowed file itself holds the values, by decision
  });

  it("block this person: their next flagged export is refused at once (a Blocked record, admins told, no task); their other exports work; others still go to review", async () => {
    const t = await team(); const { jordan, casey, owen } = t; await seed(t);
    await exp(owen);
    expect((await decide(casey, "EXF-001", "block-person", "Repeated attempts")).status).toBe(200);
    expect(flag("EXF-001")).toMatchObject({ status: "Blocked-person" });
    expect(logged("export.secret.blocked.person").at(-1)).toMatchObject({ actorId: casey.id, cat: "Security", recordId: "EXF-001",
      changes: { status: { from: "Pending", to: "Blocked-person" }, blockedPeople: { from: [], to: [owen.id] } } });
    expect(noticesOf(owen).at(-1)!.text).toMatch(/blocked your exports that hold secret-looking values.*Your other exports still work\.$/);
    const n0 = noticesOf(jordan).length;
    const r = await exp(owen); expect(r.status).toBe(403);
    expect(body<{ error: string; flag: { id: string; status: string } }>(r)).toMatchObject({ flag: { id: "EXF-002", status: "Blocked-person" }, error: expect.stringMatching(/blocked exports with secret-looking values for you, so it was refused without review/) });
    expect(logged("export.secret.flagged").at(-1)!.target).toMatch(/refused at once \(blocked for this person\)$/);
    expect(noticesOf(jordan)).toHaveLength(n0 + 1); expect(noticesOf(jordan).at(-1)!.text).toMatch(/refused at once \(EXF-002\).*no decision is needed\.$/);
    for (const admin of [jordan, casey]) expect((await tasksOf(admin)).tasks.some((x) => x.id.startsWith("export-flag:"))).toBe(false);
    expect((await decide(jordan, "EXF-002", "allow")).status).toBe(400); // nothing to decide
    // their unflagged exports still work; someone else's flagged export still goes to review
    expect((await exp(owen, { filter: { q: "Helpdesk" } })).status).toBe(200);
    expect(body<{ flag: { status: string } }>(await exp(jordan)).flag.status).toBe("Pending");
    expect((await settings(casey)).blocks.people.map((p) => p.name)).toEqual(["Owen Hart"]);
    noValueAnywhere(seen);
  });

  it("block for the whole company: everyone's flagged exports are refused at once; unflagged exports still work", async () => {
    const t = await team(); const { jordan, casey, owen } = t; await seed(t);
    await exp(owen);
    expect((await decide(jordan, "EXF-001", "block-company")).status).toBe(200);
    expect(logged("export.secret.blocked.company").at(-1)).toMatchObject({ actorId: jordan.id, changes: { companyBlock: { from: false, to: true } } });
    for (const who of [owen, casey, jordan]) {
      const r = await exp(who); expect(r.status).toBe(403);
      expect(body<{ error: string; flag: { status: string } }>(r)).toMatchObject({ flag: { status: "Blocked-company" }, error: expect.stringMatching(/blocked for the whole company, so it was refused without review/) });
    }
    expect(flags().filter((f) => f.status === "Blocked-company")).toHaveLength(4); // the decided one and the three refused at once
    for (const admin of [jordan, casey]) expect((await tasksOf(admin)).tasks.some((x) => x.id.startsWith("export-flag:"))).toBe(false);
    expect((await exp(owen, { filter: { q: "Helpdesk" } })).status).toBe(200);
    expect((await settings(casey)).blocks.company).toMatchObject({ by: "Jordan Avery", liftPending: false });
    noValueAnywhere(seen);
  });

  it("lifting a block is a four-eyes request: never the requester, an owner or the blocked person; it applies only on approval, audited", async () => {
    const t = await team(); const { jordan, casey, owen } = t; await seed(t);
    const taylor = await member("taylor@northwind.example", "admin", "Taylor Reed");
    await exp(owen); await decide(casey, "EXF-001", "block-person");
    await exp(jordan); await decide(casey, "EXF-002", "block-person"); // a blocked company admin
    // the blocked admin cannot ask for their own block to be lifted
    expect((await call("POST", "ws/export-flags/unblock", { scope: "person", userId: jordan.id, reason: "Please lift my block now" }, jordan.cookie)).status).toBe(403);
    expect((await call("POST", "ws/export-flags/unblock", { scope: "person", userId: owen.id, reason: "short" }, jordan.cookie)).status).toBe(400); // a reason is needed
    expect((await call("POST", "ws/export-flags/unblock", { scope: "company", reason: "There is no company block" }, jordan.cookie)).status).toBe(400);
    expect((await call("POST", "ws/export-flags/unblock", { scope: "person", userId: owen.id, reason: "Owen cleaned the records" }, owen.cookie)).status).toBe(403); // not a company admin
    const r = await call("POST", "ws/export-flags/unblock", { scope: "person", userId: jordan.id, reason: "Jordan removed the keys from the records" }, casey.cookie);
    expect(r.status).toBe(202); const id = body<{ pending: string }>(r).pending;
    expect(logged(`approval.${EXPORT_UNBLOCK_KIND}.requested`).at(-1)).toMatchObject({ actorId: casey.id });
    expect((await settings(taylor)).requests.find((x) => x.id === id)).toMatchObject({ kind: EXPORT_UNBLOCK_KIND, status: "Pending" });
    expect((await settings(taylor)).blocks.people.find((p) => p.id === jordan.id)!.liftPending).toBe(true);
    expect((await call("POST", "ws/export-flags/unblock", { scope: "person", userId: jordan.id, reason: "Jordan removed the keys from the records" }, taylor.cookie)).status).toBe(400); // one at a time
    // not applied yet
    expect(body<{ flag: { status: string } }>(await exp(jordan)).flag.status).toBe("Blocked-person");
    expect((await call("POST", `ws/four-eyes/${id}/approve`, { reason: "Approving my own request" }, casey.cookie)).status).toBe(403); // never the requester
    expect((await call("POST", `ws/four-eyes/${id}/approve`, { reason: "Lifting my own block" }, jordan.cookie)).status).toBe(403); // never the blocked person
    expect((await call("POST", `ws/four-eyes/${id}/approve`, { reason: "Records are clean now" }, owen.cookie)).status).toBe(403); // never an owner
    expect((await tasksOf(taylor)).tasks.find((x) => x.id === `approval:${id}`)).toMatchObject({ decision: true, path: "/ws/team/exports" });
    expect((await tasksOf(jordan)).tasks.some((x) => x.id === `approval:${id}`)).toBe(false);
    expect(body<{ flag: { status: string } }>(await exp(jordan)).flag.status).toBe("Blocked-person");
    expect((await call("POST", `ws/four-eyes/${id}/approve`, { reason: "Records are clean now, agreed" }, taylor.cookie)).status).toBe(200);
    expect(logged("export.secret.unblocked").at(-1)).toMatchObject({ actorId: taylor.id, cat: "Security", recordKind: "export-settings", recordId: "flag-blocks",
      changes: { blockedPeople: { from: [jordan.id, owen.id].sort(), to: [owen.id] } }, target: expect.stringMatching(/requested by Casey Morgan, approved by Taylor Reed/) });
    expect(noticesOf(jordan).some((n) => /no longer blocked/.test(n.text))).toBe(true);
    expect(body<{ flag: { status: string } }>(await exp(jordan)).flag.status).toBe("Pending"); // back to review
    expect(body<{ flag: { status: string } }>(await exp(owen)).flag.status).toBe("Blocked-person"); // the other block stays
    // a company-wide block: the same request and engine; without another admin to approve, it cannot be asked
    await decide(taylor, "EXF-005", "block-company");
    const c = await call("POST", "ws/export-flags/unblock", { scope: "company", reason: "The secrets were rotated and removed" }, jordan.cookie); expect(c.status).toBe(202);
    expect((await call("POST", `ws/four-eyes/${body<{ pending: string }>(c).pending}/reject`, { reason: "Keep it until the review ends" }, casey.cookie)).status).toBe(200);
    expect((await settings(casey)).blocks.company).not.toBeNull();
    noValueAnywhere(seen);
  });

  it("lifting needs a second admin who is not the blocked person", async () => {
    const t = await team(); const { jordan, casey } = t; await seed(t);
    await exp(jordan); await decide(casey, "EXF-001", "block-person");
    const r = await call("POST", "ws/export-flags/unblock", { scope: "person", userId: jordan.id, reason: "Jordan removed the keys" }, casey.cookie);
    expect(r.status).toBe(400); expect(body<{ error: string }>(r).error).toMatch(/No other company admin/);
  });
});

describe("an export whose list is longer than the store returns (paging phase 2b: refused, never cut)", () => {
  /** Fills the company's commitments straight into the stand-in store (as many as a long list would hold). Commitments are a list the
   *  export still reads whole (not yet read a page at a time: phase 3). */
  function fill(n: number) {
    for (let i = 1; i <= n; i++) ws.rows.set(`${ACME}\u0000commitment\u0000CM-${i}`, { tenantId: ACME, kind: "commitment", id: `CM-${i}`, data: { id: `CM-${i}`, name: `Contract ${i}`, detail: "Notify within 48 hours", status: "OK", by: "Jordan Avery", byId: "", at: "2027-01-01" }, version: 1, created: clock + i });
  }
  it("at the store's limit the file holds every row; one more and the export is refused with the reason, audited, and no file is made", async () => {
    const { owen } = await team();
    fill(WS_LIST_LIMIT);
    const full = await exp(owen); expect(full.status).toBe(200);
    expect(csv(full).split("\r\n")).toHaveLength(WS_LIST_LIMIT + 1); // the header and every one of the 5,000 rows
    expect(full.headers!["x-export-truncated"]).toBeUndefined(); expect(full.headers!["x-export-row-limit"]).toBeUndefined(); // phase 3c-1c's headers are gone
    expect(logged("data.exported").at(-1)).toMatchObject({ actorId: owen.id, target: expect.stringMatching(/^Commitments: 5000 of 5000 rows, CSV; filters: none; file [A-Za-z0-9-]+\.csv$/) });
    fill(WS_LIST_LIMIT + 1);
    const exported = logged("data.exported").length;
    const r = await exp(owen); expect(r.status).toBe(400); expect(r.bytes).toBeUndefined();
    expect(body(r)).toEqual({ error: exportListTooLongMsg(WS_LIST_LIMIT), code: EXPORT_TOO_LARGE });
    expect(logged("data.export.refused")).toEqual([expect.objectContaining({ actorId: owen.id, cat: "Data", tenantId: ACME,
      target: "Commitments: a list behind it holds more than 5000 records (commitment), CSV; filters: none; no file made" })]);
    // a filter does not help (the list was cut before it), and the entry names the filters, never their values
    const f = await exp(owen, { filter: { q: "Contract 4999", filters: { status: "OK" } } }); expect(f.status).toBe(400);
    expect(logged("data.export.refused").at(-1)!.target).toBe("Commitments: a list behind it holds more than 5000 records (commitment), CSV; filters: search, status; no file made");
    expect(logged("data.exported")).toHaveLength(exported); // nothing was exported
  });
  it("a short list: the file, with no warning", async () => {
    const { owen } = await team(); fill(10);
    const r = await exp(owen); expect(r.status).toBe(200); expect(csv(r).split("\r\n")).toHaveLength(11);
    expect(logged("data.export.refused")).toEqual([]);
  });
});
