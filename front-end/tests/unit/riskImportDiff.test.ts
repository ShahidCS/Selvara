import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COOKIE, handle, type Req, type Res } from "@/server/core";
import { MemoryAuth, MemoryStore } from "@/server/memory";
import { MemoryDirectory } from "@/server/directory";
import { MemoryPlatform } from "@/server/platform";
import { MemorySupport } from "@/server/support";
import { MemoryWsStore } from "@/server/ws/store";
import { MemoryFileStore } from "@/server/ws/files";
import type { Deps } from "@/server/types";
import { totpAt } from "@/lib/totp";
import { IMPORT_DIFF_DENY, IMPORT_DIFF_GONE, IMPORT_DIFF_PAGE, IMPORT_SINCE_TEXT, importChanges, importDiffBlock, type ImportDiff, type ImportDiffValues } from "@/lib/riskImportDiff";
import { approvals } from "@/lib/approvals";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { getActor } from "@/lib/sod";
import type { Apply, Parsed } from "@/features/risk/import/convert";
import { commitRiskImport, decideRiskImport, riskImportDiff, withdrawRiskImport } from "@/features/risk/services/riskImport";
import { ImportDiffRowCard } from "@/features/risk/ImportDiffView";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

/* Owner decision 2026-12-06, item 5: a staged risk import shows its approver a field-level diff (before and after for each updated risk,
   every value for a new one), served by the server from the staged rows and the register as it is now, only to an admin who could decide it
   or to its importer. Through `handle`, as /api runs it, against the in-memory stand-ins; then the shared rule and the demonstration's store.
   Synthetic people and companies only. */
const ORIGIN = "https://app.example.test";
let clock = 1_800_000_000_000; let d: Deps; let auth: MemoryAuth; let store: MemoryStore; let dir: MemoryDirectory; let ws: MemoryWsStore; let ACME = ""; let OTHER = "";
const used = new Map<string, number>();
beforeEach(() => {
  clock = 1_800_000_000_000; used.clear(); auth = new MemoryAuth(() => clock); store = new MemoryStore(() => clock); dir = new MemoryDirectory(store);
  const plat = new MemoryPlatform(store, dir); ws = new MemoryWsStore(store);
  ACME = dir.addCompany("acme-eu", "Acme Test Co"); OTHER = dir.addCompany("other-co", "Other Test Co");
  d = { auth, store, dir, plat, sup: new MemorySupport(store, dir, plat), ws, files: new MemoryFileStore(), site: { origin: ORIGIN, rpId: "app.example.test" }, secret: "x".repeat(40), now: () => clock };
});
const PW = "Lantern-orbit-Quince-71";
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
async function member(email: string, role: string, person: string, company = ACME) {
  const id = await auth.createUser(email, PW, person); await auth.confirmUser(id);
  await store.insertProfile({ id, email, person, status: "Active", requestedAt: clock }); dir.addMember(company, id, role);
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return { id, cookie: v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1] };
}
/** Signs in again (after the clock moves on, the earlier session has ended). */
async function signIn(email: string) {
  const st = await call("POST", "auth/sign-in", { email, password: PW });
  const v = await call("POST", "auth/sign-in/verify", { ticket: (st.body as { ticket: string }).ticket, code: await code(email) });
  return v.cookies![0].match(new RegExp(`${COOKIE}=([^;]*)`))![1];
}
const body = <T,>(r: Res) => r.body as T;
const day = (n: number) => new Date(clock + n * 86400_000).toISOString().slice(0, 10);
async function team() {
  const jordan = await member("jordan@acme.example", "admin", "Jordan Avery");
  const casey = await member("casey@acme.example", "admin", "Casey Morgan");
  const owen = await member("owen@acme.example", "owner", "Owen Hart");
  const ana = await member("ana@acme.example", "analyst", "Ana Silva");
  const lee = await member("lee@acme.example", "analyst", "Lee Park");
  const priya = await member("priya@acme.example", "employee", "Priya Nair");
  return { jordan, casey, owen, ana, lee, priya };
}
type Team = Awaited<ReturnType<typeof team>>;
const riskRow = (id: string) => ws.rows.get(`${ACME}\u0000risk\u0000${id}`)!;
const stagedRow = () => [...ws.rows.values()].find((x) => x.kind === "risk-import" && !x.deleted)!;
/** RK-01 "Phishing of staff", owned by Owen Hart, added by Ana Silva; inherent 3 x 3, residual 2 x 2 (so current 2 x 2). */
async function phishing(t: Team) {
  const r = await call("POST", "ws/risks", { title: "Phishing of staff", desc: "Staff receive phishing emails", cat: "People", ownerId: t.owen.id, treat: "Mitigate", l: 3, i: 3, rl: 2, ri: 2 }, t.ana.cookie);
  expect(body<{ id: string }>(r).id).toBe("RK-01");
}
async function stage(cookie: string, rows: Record<string, unknown>[], fileName = "register.csv") {
  const r = body<{ staged?: boolean; approvalId: string }>(await call("POST", "ws/risks/import", { fileName, scale: "1-5", rows }, cookie));
  expect(r.staged).toBe(true); return r.approvalId;
}
const diffOf = async (id: string, cookie: string, from?: number) => call("GET", `ws/risk-imports/${id}${from === undefined ? "" : `/from/${from}`}`, {}, cookie);

describe("the server serves the staged import's field-level diff", () => {
  it("an updated risk shows only the fields that change, current and imported, with the rest counted; a new risk shows every value; people by name", async () => {
    const t = await team(); await phishing(t);
    const id = await stage(t.ana.cookie, [
      { id: "RK-01", title: "Phishing of staff", cat: "People", owner: "Casey Morgan", l: 4, i: 3, rl: 2, ri: 2, treat: "Mitigate" },
      { id: "RK-50", title: "Vendor outage", cat: "Third party", owner: "Owen Hart", l: 2, i: 4, rl: 1, ri: 3, treat: "Accept", due: day(30), controls: "Exit plan" },
    ]);
    const logged = store.auditLog.length;
    const res = await diffOf(id, t.jordan.cookie); expect(res.status).toBe(200);
    const dif = body<ImportDiff>(res);
    expect(dif).toMatchObject({ approvalId: id, fileName: "register.csv", stagedBy: "Ana Silva", mine: false, from: 0, page: IMPORT_DIFF_PAGE, counts: { rows: 2, update: 1, new: 1, closed: 0, skipped: 0, changedSince: 0 } });
    expect(dif.stagedAt).toBeLessThan(dif.expiresAt);
    const [upd, add] = dif.rows;
    expect(upd).toMatchObject({ n: 1, id: "RK-01", title: "Phishing of staff", kind: "update", since: "same", unchanged: 11 });
    expect(upd.changes).toEqual([
      { field: "owner", label: "Owner", current: "Owen Hart", imported: "Casey Morgan" },
      { field: "l", label: "Inherent likelihood", current: "3", imported: "4" },
      { field: "cl", label: "Current likelihood", current: "2", imported: "3" },
    ]);
    expect(add).toMatchObject({ n: 2, id: "RK-50", title: "Vendor outage", kind: "new", since: null, unchanged: 0 });
    expect(Object.fromEntries(add.changes.map((c) => [c.field, c.imported]))).toEqual({
      title: "Vendor outage", desc: "Existing controls: Exit plan", cat: "Third party", owner: "Owen Hart", l: "2", i: "4", cl: "1", ci: "3", rl: "1", ri: "3",
      treat: "Mitigate", planned: day(30), status: "Open", review: "Draft",
    });
    expect(add.changes.every((c) => c.current === "")).toBe(true);
    expect(add.notes).toContain("The file asks for treatment Accept; a new risk starts as Mitigate (record an acceptance through the workflow).");
    // people by name, never a user id
    const text = JSON.stringify(dif); for (const p of [t.jordan, t.casey, t.owen, t.ana]) expect(text).not.toContain(p.id);
    expect(store.auditLog.length).toBe(logged); // a read, not audited (like the other approval details); nothing written
    // the decision is unchanged: approving applies what the diff showed, once
    expect(body<{ nUpd: number; nNew: number }>(await call("POST", `ws/risk-imports/${id}/approve`, { reason: "Checked the changes against the register" }, t.jordan.cookie))).toMatchObject({ nUpd: 1, nNew: 1 });
    expect(riskRow("RK-01").data).toMatchObject({ owner: "Casey Morgan", l: 4, cl: 3 });
    expect(riskRow("RK-50").data).toMatchObject({ title: "Vendor outage", treat: "Mitigate", planned: day(30) });
    const after = await diffOf(id, t.jordan.cookie); expect(after.status).toBe(403); expect(after.body).toEqual({ error: "Request is approved." });
  });

  it("a risk changed since staging is flagged and shows its current value, never the staged one; the staged record keeps each version", async () => {
    const t = await team(); await phishing(t);
    const id = await stage(t.ana.cookie, [{ id: "RK-01", title: "Phishing of staff", cat: "People", l: 5, i: 3, rl: 2, ri: 2, treat: "Mitigate" }]);
    expect((stagedRow().data as { versions: Record<string, number> }).versions).toEqual({ "RK-01": riskRow("RK-01").version });
    expect(body<ImportDiff>(await diffOf(id, t.casey.cookie)).rows[0].since).toBe("same");
    expect((await call("POST", "ws/risks/RK-01/scores", { scores: { l: 4 } }, t.jordan.cookie)).status).toBe(200); // after staging
    const dif = body<ImportDiff>(await diffOf(id, t.casey.cookie));
    expect(dif.counts.changedSince).toBe(1);
    expect(dif.rows[0]).toMatchObject({ since: "changed", kind: "update" });
    expect(dif.rows[0].changes.find((c) => c.field === "l")).toEqual({ field: "l", label: "Inherent likelihood", current: "4", imported: "5" });
    expect(IMPORT_SINCE_TEXT.changed).toBe("This risk changed after the import was staged. The current values are shown.");
    // an import staged before versions were kept: whether it changed is not known
    delete (stagedRow().data as { versions?: unknown }).versions;
    expect(body<ImportDiff>(await diffOf(id, t.casey.cookie)).rows[0].since).toBe("unknown");
  });

  it("shows what approving does: a closed risk left unchanged, an approved review back to Draft, an owner the file names who cannot be set", async () => {
    const t = await team(); await phishing(t);
    expect(body<{ id: string }>(await call("POST", "ws/risks", { title: "Lost laptops", cat: "Technology", ownerId: t.owen.id, treat: "Mitigate", l: 3, i: 3, rl: 2, ri: 2 }, t.ana.cookie)).id).toBe("RK-02");
    Object.assign(riskRow("RK-01").data as object, { review: "Approved", approvedBy: "Casey Morgan", approvedById: t.casey.id });
    Object.assign(riskRow("RK-02").data as object, { status: "Closed" });
    const id = await stage(t.ana.cookie, [
      { id: "RK-01", title: "Phishing of staff", cat: "People", owner: "Nobody Known", l: 3, i: 3, rl: 2, ri: 2, treat: "Mitigate", status: "Closed" },
      { id: "RK-02", title: "Lost laptops and phones", cat: "Technology", l: 3, i: 3, rl: 2, ri: 2 },
      { title: "Insider data theft", cat: "People", l: 2, i: 5, rl: 1, ri: 4 },
    ]);
    const dif = body<ImportDiff>(await diffOf(id, t.jordan.cookie));
    expect(dif.counts).toMatchObject({ rows: 3, update: 1, new: 1, closed: 1 });
    const [a, b, c] = dif.rows;
    expect(a.changes).toEqual([{ field: "review", label: "Review", current: "Approved", imported: "Draft" }]);
    expect(a.unchanged).toBe(13);
    expect(a.notes).toEqual([
      'Owner not set: the file names "Nobody Known", and there is not one member of that name whose role can work on risks.',
      "Import asked for status Closed; status kept (use the workflow to change it)",
    ]);
    expect(b).toMatchObject({ id: "RK-02", title: "Lost laptops", kind: "closed", changes: [], notes: ["Closed risks are final: the import leaves this one unchanged."] });
    expect(c).toMatchObject({ id: "", kind: "new", title: "Insider data theft" });
    expect(c.notes).toContain("An ID is assigned when the import is approved.");
    expect(c.changes.find((x) => x.field === "owner")?.imported).toBe("Unassigned");
  });

  it("pages a large import, a page of 100 rows at a time, with the counts of the whole file", async () => {
    const t = await team(); await phishing(t);
    const rows = [{ id: "RK-01", title: "Phishing of staff", cat: "People", l: 4, i: 3, rl: 2, ri: 2 }, ...Array.from({ length: 149 }, (_, i) => ({ title: `Imported risk ${i + 1}`, l: 2, i: 2, rl: 1, ri: 1 }))];
    const id = await stage(t.ana.cookie, rows, "big.csv");
    const p1 = body<ImportDiff>(await diffOf(id, t.jordan.cookie));
    expect(p1.counts).toMatchObject({ rows: 150, update: 1, new: 149 }); expect(p1.rows).toHaveLength(100); expect(p1.rows[99].n).toBe(100);
    const p2 = body<ImportDiff>(await diffOf(id, t.jordan.cookie, 100));
    expect(p2.from).toBe(100); expect(p2.rows.map((x) => x.n)).toEqual(Array.from({ length: 50 }, (_, i) => 101 + i));
    for (const bad of ["-1", "abc", "1.5", "5000"]) expect((await call("GET", `ws/risk-imports/${id}/from/${bad}`, {}, t.jordan.cookie)).status).toBe(400);
  });
});

describe("only an admin who could decide the import, or its importer, may read the diff", () => {
  it("refuses everyone else, deny by default, and another company's request is not found", async () => {
    const t = await team(); await phishing(t);
    const id = await stage(t.ana.cookie, [{ id: "RK-01", title: "Phishing of staff", l: 4, i: 3, rl: 2, ri: 2 }]);
    for (const who of [t.owen, t.lee]) { const r = await diffOf(id, who.cookie); expect(r.status).toBe(403); expect(r.body).toEqual({ error: IMPORT_DIFF_DENY }); }
    const emp = await diffOf(id, t.priya.cookie); expect(emp.status).toBe(403); expect(emp.body).toEqual({ error: "Not permitted." }); // cannot open Risk
    const mine = await diffOf(id, t.ana.cookie); expect(mine.status).toBe(200); expect(body<ImportDiff>(mine).mine).toBe(true); // the importer
    const outsider = await member("riley@other.example", "admin", "Riley Quinn", OTHER);
    expect((await diffOf(id, outsider.cookie)).status).toBe(404);
    expect((await call("GET", "ws/risk-imports/00000000-0000-4000-8000-000000000999", {}, t.jordan.cookie)).status).toBe(404);
    expect((await call("GET", `ws/risk-imports/${id}`)).status).toBe(401); // no session
    // an admin who staged it reads it but may not decide it; another admin may do both
    const own = await stage(t.jordan.cookie, [{ id: "RK-01", title: "Phishing of staff", l: 2, i: 3, rl: 2, ri: 2 }], "own.csv");
    expect(body<ImportDiff>(await diffOf(own, t.jordan.cookie)).mine).toBe(true);
    expect((await call("POST", `ws/risk-imports/${own}/approve`, { reason: "Checked my own file" }, t.jordan.cookie)).status).toBe(403);
    expect(body<ImportDiff>(await diffOf(own, t.casey.cookie)).mine).toBe(false);
    // once withdrawn or expired, nobody reads it
    expect((await call("POST", `ws/risk-imports/${own}/withdraw`, {}, t.jordan.cookie)).status).toBe(200);
    expect((await diffOf(own, t.jordan.cookie)).body).toEqual({ error: "Request is withdrawn." });
    expect((await diffOf(own, t.casey.cookie)).body).toEqual({ error: "Request is withdrawn." });
    clock += 73 * 3600_000; // past the 72 hours a staged import waits
    expect((await diffOf(id, await signIn("casey@acme.example"))).body).toEqual({ error: "Request has expired." });
    expect((await diffOf(id, await signIn("ana@acme.example"))).body).toEqual({ error: "Request has expired." });
  });

  it("the staged rows are gone once the import is decided", async () => {
    const t = await team(); await phishing(t);
    const id = await stage(t.ana.cookie, [{ id: "RK-01", title: "Phishing of staff", l: 4, i: 3, rl: 2, ri: 2 }]);
    stagedRow().deleted = clock; // as if removed by a sweep while the request was still open
    expect((await diffOf(id, t.jordan.cookie)).body).toEqual({ error: IMPORT_DIFF_GONE });
  });

  it("the shared rule: the requester while pending, else an approver role who has not voted, is not forbidden and is in time", () => {
    const now = 1_000; const a = { status: "Pending", expiresAt: 2_000, approverRoles: ["admin"], requestedBy: "u-ana", forbid: ["u-sub"], votes: ["u-old"] };
    expect(importDiffBlock({ key: "u-ana", base: "analyst" }, a, now)).toBeNull();
    expect(importDiffBlock({ key: "u-jordan", base: "admin" }, a, now)).toBeNull();
    expect(importDiffBlock({ key: "u-owen", base: "owner" }, a, now)).toBe(IMPORT_DIFF_DENY);
    expect(importDiffBlock({ key: "", base: "owner" }, { ...a, requestedBy: "" }, now)).toBe(IMPORT_DIFF_DENY); // an empty key matches nobody
    expect(importDiffBlock({ key: "u-sub", base: "admin" }, a, now)).toMatch(/^Segregation of duties/);
    expect(importDiffBlock({ key: "u-old", base: "admin" }, a, now)).toBe("You have already approved this request.");
    expect(importDiffBlock({ key: "u-jordan", base: "admin" }, { ...a, expiresAt: now }, now)).toBe("Request has expired.");
    expect(importDiffBlock({ key: "u-ana", base: "analyst" }, { ...a, expiresAt: now }, now)).toBe("Request has expired.");
    expect(importDiffBlock({ key: "u-ana", base: "analyst" }, { ...a, status: "Rejected" }, now)).toBe("Request is rejected.");
  });

  it("compares the owner as a person, not a spelling of a name", () => {
    const v = (owner: string, ownerKey: string): ImportDiffValues => ({ ownerKey, values: { title: "T", desc: "", cat: "AI", owner, l: "1", i: "1", cl: "1", ci: "1", rl: "1", ri: "1", treat: "Mitigate", planned: "", status: "Open", review: "Draft" } });
    expect(importChanges(v("Jordan Avery", "u1"), v("J. Avery", "u1")).changes).toEqual([]); // the same person
    expect(importChanges(v("Unassigned", ""), v("Unassigned", "")).changes).toEqual([]);
    expect(importChanges(v("Jordan Avery", "u1"), v("Jordan Avery", "u2")).changes.map((c) => c.field)).toEqual(["owner"]); // two people of one name
  });
});

describe("the demonstration's store shows the same diff, under the same rule", () => {
  type R = Record<string, unknown>;
  const added: string[] = [];
  const addRisk = (id: string, x: R = {}) => { const r: R = { id, title: "Demo phishing", desc: "", owner: "Someone Else", cat: "People", l: 3, i: 3, cl: 2, ci: 2, rl: 2, ri: 2, status: "Open", treat: "Mitigate", review: "Draft", history: [], actions: [], linked: [], _n: true, ...x }; DATA.risks.push(r); added.push(id); return r; };
  const parsed = (a: Partial<Apply> & { id: string; mode: "New" | "Update"; title: string }): Parsed => {
    const ap: Apply = { cat: "People", owner: "Someone Else", l: 3, i: 3, rl: 2, ri: 2, treat: "Mitigate", status: "Open", due: "", controls: "", ...a };
    return { row: 2, result: a.mode, title: ap.title, id: ap.id, cat: ap.cat, owner: ap.owner, inh: ap.l * ap.i, res: ap.rl * ap.ri, notes: "", _apply: ap };
  };
  afterEach(() => { approvals.set({ list: [] }); for (const id of added.splice(0)) { const i = DATA.risks.findIndex((r) => r.id === id); if (i >= 0) DATA.risks.splice(i, 1); } appStore.set({ role: "super" }); });

  it("the approver sees the changed fields, the unchanged count, every value of a new risk, and a risk changed since staging", async () => {
    const r = addRisk("RK-DIFF1");
    appStore.set({ role: "analyst" }); const importer = getActor().name;
    const st = await commitRiskImport([
      parsed({ id: "RK-DIFF1", mode: "Update", title: "Demo phishing", l: 4, owner: "Sam Doe" }),
      parsed({ id: "RK-DIFF2", mode: "New", title: "Demo vendor outage", cat: "Third party", treat: "Accept", controls: "Exit plan" }),
    ], "demo.csv", "1-5");
    expect(st.staged).toBe(true); added.push("RK-DIFF2");
    appStore.set({ role: "admin" });
    const dif = await riskImportDiff(st.approvalId!);
    expect(dif).toMatchObject({ fileName: "demo.csv", stagedBy: importer, mine: false, counts: { rows: 2, update: 1, new: 1, changedSince: 0 } });
    expect(dif.rows[0]).toMatchObject({ id: "RK-DIFF1", kind: "update", since: "same", unchanged: 11 });
    expect(dif.rows[0].changes).toEqual([
      { field: "owner", label: "Owner", current: "Someone Else", imported: "Sam Doe" },
      { field: "l", label: "Inherent likelihood", current: "3", imported: "4" },
      { field: "cl", label: "Current likelihood", current: "2", imported: "3" },
    ]);
    expect(dif.rows[1]).toMatchObject({ id: "RK-DIFF2", kind: "new", since: null });
    expect(Object.fromEntries(dif.rows[1].changes.map((c) => [c.field, c.imported]))).toMatchObject({ title: "Demo vendor outage", desc: "Existing controls: Exit plan", cat: "Third party", treat: "Mitigate", status: "Open", review: "Draft" });
    expect(dif.rows[1].notes).toContain("The file asks for treatment Accept; a new risk starts as Mitigate (record an acceptance through the workflow).");
    expect(DATA.risks.some((x) => x.id === "RK-DIFF2")).toBe(false); // nothing applied by reading
    r.l = 5; // changed after staging
    const again = await riskImportDiff(st.approvalId!);
    expect(again.counts.changedSince).toBe(1);
    expect(again.rows[0].since).toBe("changed");
    expect(again.rows[0].changes.find((c) => c.field === "l")).toMatchObject({ current: "5", imported: "4" });
    // approving is unchanged and applies once; then the diff is gone
    const res = await decideRiskImport(st.approvalId!, "approve", "Checked the changes against the register");
    expect(res).toMatchObject({ nNew: 1, nUpd: 1 }); expect(r.l).toBe(4);
    await expect(riskImportDiff(st.approvalId!)).rejects.toThrow("Request is approved.");
  });

  it("refuses anyone but an admin who could decide it or its importer", async () => {
    addRisk("RK-DIFF3");
    appStore.set({ role: "analyst" });
    const st = await commitRiskImport([parsed({ id: "RK-DIFF3", mode: "Update", title: "Changed by the file" })], "demo2.csv", "1-5");
    expect((await riskImportDiff(st.approvalId!)).mine).toBe(true); // the importer
    for (const role of ["owner", "employee", "auditor"]) { appStore.set({ role }); await expect(riskImportDiff(st.approvalId!)).rejects.toThrow(IMPORT_DIFF_DENY); }
    appStore.set({ role: "admin" }); expect((await riskImportDiff(st.approvalId!)).rows[0].kind).toBe("update");
    await expect(riskImportDiff("AP-NOPE")).rejects.toThrow("Request not found.");
    appStore.set({ role: "analyst" }); await withdrawRiskImport(st.approvalId!);
    await expect(riskImportDiff(st.approvalId!)).rejects.toThrow("Request is withdrawn.");
  });
});

describe("the screen", () => {
  it("shows each change as its current and imported value, the unchanged count, and status as an icon and a label", () => {
    const html = renderToStaticMarkup(createElement(ImportDiffRowCard, { base: "imp-t", r: {
      n: 1, id: "RK-01", title: "Phishing of staff", kind: "update", since: "changed", unchanged: 11, notes: ["Import asked for status Closed; status kept (use the workflow to change it)"],
      changes: [{ field: "owner", label: "Owner", current: "Owen Hart", imported: "Casey Morgan" }, { field: "planned", label: "Planned date", current: "", imported: "2027-01-31" }],
    } }));
    expect(html).toContain("Row 1: RK-01 Phishing of staff");
    expect(html).toMatch(/class="chip info"><svg[^]*?<\/svg>Update<\/span>/);
    expect(html).toMatch(/class="chip warn"><svg[^]*?<\/svg>Changed since staging<\/span>/);
    expect(html).toContain(IMPORT_SINCE_TEXT.changed);
    expect(html).toMatch(/data-field="owner"[^]*Current: <\/span>Owen Hart[^]*Imported: <\/span>Casey Morgan/);
    expect(html).toMatch(/data-field="planned"[^]*Current: <\/span><span[^>]*>Not set<\/span>/);
    expect(html).toContain("11 fields unchanged");
    expect(html).not.toMatch(/#[0-9a-f]{3,6}\b/i); // design tokens only
    const fresh = renderToStaticMarkup(createElement(ImportDiffRowCard, { base: "imp-t", r: { n: 2, id: "", title: "Insider data theft", kind: "new", since: null, unchanged: 0, notes: [], changes: [{ field: "title", label: "Title", current: "", imported: "Insider data theft" }] } }));
    expect(fresh).toContain("Row 2: new ID on approval Insider data theft"); expect(fresh).toMatch(/class="chip ok"><svg[^]*?<\/svg>New risk<\/span>/);
    expect(fresh).not.toContain("Current:"); expect(fresh).not.toContain("unchanged");
  });
});
