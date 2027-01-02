import { beforeAll, describe, expect, it } from "vitest";
import { PAGE_DEFAULT, PAGE_MAX, WsTooLarge, cursorOf, type Actor, type Page, type Rec, type ScanCursor, type WsStore, type WsTx } from "@/server/ws/store";
import type { Where } from "@/server/ws/fields";
import { asIncident, incidentScope, seesIncident } from "@/lib/incidents";
import { INCIDENT_TABS, inTab, incidentKpis, kpiWheres, tabWhere, type IncidentKpi } from "@/lib/incidentSteps";

/* Paging phase 1a: the contract of the store's targeted reads (getMany, find, exists, count, scan), run against the in-memory stand-in
   (tests/unit/wsReads.test.ts) and against Postgres (tests/db/paging.test.ts), so both stores give the same answers: equality, `in`, `not`,
   jsonb containment and the reviewed boolean predicate; missing and null values; order by (created, id) with ids in code-point ("C") order
   and ties on created; removed records and other companies never returned; limits refused, never cut; `_v` and `_stamps` on every record;
   and the audit entries naming records read by these reads. Synthetic data only. */
export interface ReadsHarness {
  ws: WsStore; X: Actor; Y: Actor; t0: number;
  /** The record named by this company's entries with this action, oldest first. */
  audits(tenantId: string, action: string): Promise<{ recordKind: string | null; recordId: string | null }[]>;
}

const ids = (xs: Rec[]) => xs.map((x) => x.id);
const ASC = ["B", "G-10", "G-9", "a", "X1", "Z", "g-1"]; // created T1: B, G-10, G-9, a (a tie); T2: X1, Z, g-1; code-point order within a time

export function wsReadsContract(store: string, harness: () => ReadsHarness) {
  describe(`paging phase 1a: targeted reads (${store})`, () => {
    let h: ReadsHarness; let tx: <T>(work: (t: WsTx) => Promise<T>, a?: Actor) => Promise<T>;
    beforeAll(async () => {
      h = harness(); const T = h.t0;
      tx = (work, a = h.X) => h.ws.tx(a, T + 10_000, work);
      await h.ws.tx(h.X, T + 1, async (t) => { // T1: four records created in one unit of work (the same created time)
        await t.insert("grant", "G-10", { id: "G-10", userId: "u1", system: "Vault", level: "Admin" });
        await t.insert("grant", "a", { id: "a", userId: "u2", system: "HR", level: "Super Admin" });
        await t.insert("grant", "G-9", { id: "G-9", userId: "u1", system: "vault", level: "Read" });
        await t.insert("grant", "B", { id: "B", userId: null, system: "HR", level: "superadmin" });
      });
      await h.ws.tx(h.X, T + 2, async (t) => {
        await t.insert("grant", "Z", { id: "Z", system: "Wiki", level: "admin-ro" });
        await t.insert("grant", "g-1", { id: "g-1", userId: "u2", system: "Vault", level: "Write" });
        await t.insert("grant", "X1", { id: "X1", userId: "u3", system: "Wiki", level: null });
        await t.insert("grant", "DEL", { id: "DEL", userId: "u1", system: "Vault", level: "Admin" });
      });
      await h.ws.tx(h.X, T + 3, async (t) => { const r = (await t.get("grant", "DEL"))!; await t.remove("grant", "DEL", r.version); });
      await h.ws.tx(h.Y, T + 1, async (t) => { // another company, with the same ids and values
        await t.insert("grant", "G-10", { id: "G-10", userId: "u1", system: "Vault", level: "Admin" });
        await t.insert("grant", "Y-1", { id: "Y-1", userId: "u1", system: "Vault", level: "Admin" });
      });
      await h.ws.tx(h.X, T + 4, async (t) => {
        await t.insert("risk", "R1", { id: "R1", ownerId: "u1", status: "Open", actions: [{ ownerId: "u2", done: false }] });
        await t.insert("risk", "R2", { id: "R2", ownerId: "u2", status: "Closed", actions: [{ ownerId: "u2", done: true }, { ownerId: "u3", done: false }] });
        await t.insert("risk", "R3", { id: "R3", ownerId: "u1", actions: null });
        await t.insert("risk", "R4", { id: "R4", status: "Accepted" });
        await t.insert("risk", "R5", { id: "R5", actions: ["u2", 7] });
      });
    });

    it("equality, in, null and missing values; removed records and another company's never", async () => {
      expect(ids(await tx((t) => t.find("grant", { userId: "u1" })))).toEqual(["G-10", "G-9"]);
      expect(ids(await tx((t) => t.find("grant", { userId: { in: ["u1", "u2", "u1"] } })))).toEqual(["G-10", "G-9", "a", "g-1"]);
      expect(ids(await tx((t) => t.find("grant", { userId: null })))).toEqual(["B", "Z"]); // JSON null and missing
      expect(ids(await tx((t) => t.find("grant", { system: "Vault" })))).toEqual(["G-10", "g-1"]); // exact text, case included
      expect(ids(await tx((t) => t.find("grant", { system: "Vault", userId: "u2" })))).toEqual(["g-1"]);
      expect(ids(await tx((t) => t.find("grant", { userId: "u1" }), h.Y))).toEqual(["G-10", "Y-1"]);
      expect(ids(await tx((t) => t.find("grant", { userId: "nobody" })))).toEqual([]);
    });

    it("the reviewed predicate for admin-like levels (a superset of isPrivilegedLevel), and not-equal", async () => {
      expect(ids(await tx((t) => t.find("grant", { adminLike: true })))).toEqual(["B", "G-10", "a", "Z"]);
      expect(ids(await tx((t) => t.find("grant", { adminLike: false })))).toEqual(["G-9", "g-1"]);
      expect(ids(await tx((t) => t.find("grant", { adminLike: null })))).toEqual(["X1"]);
      expect(ids(await tx((t) => t.find("risk", { status: { not: "Closed" } })))).toEqual(["R1", "R3", "R4", "R5"]); // a missing status is not "Closed"
    });

    it("jsonb containment", async () => {
      expect(ids(await tx((t) => t.find("risk", { actions: { contains: [{ ownerId: "u2" }] } })))).toEqual(["R1", "R2"]);
      expect(ids(await tx((t) => t.find("risk", { actions: { contains: [{ ownerId: "u2", done: false }] } })))).toEqual(["R1"]); // one element holds both
      expect(ids(await tx((t) => t.find("risk", { actions: { contains: [{ ownerId: "u3" }] }, status: "Closed" })))).toEqual(["R2"]);
      expect(ids(await tx((t) => t.find("risk", { actions: { contains: "u2" } })))).toEqual(["R5"]); // an array holds a scalar at the top
      expect(ids(await tx((t) => t.find("risk", { actions: { contains: [7, "u2"] } })))).toEqual(["R5"]);
      expect(ids(await tx((t) => t.find("risk", { actions: { contains: [] } })))).toEqual(["R1", "R2", "R5"]); // every array holds the empty one
    });

    it("order by created then id in code-point order, ties included; newest first; exists and count", async () => {
      expect(ids(await tx((t) => t.find("grant", {})))).toEqual(ASC);
      expect(ids(await tx((t) => t.find("grant", {}, { order: "desc" })))).toEqual([...ASC].reverse());
      expect(await tx((t) => t.count("grant"))).toBe(7);
      expect(await tx((t) => t.count("grant", { userId: "u1" }))).toBe(2);
      expect(await tx((t) => t.count("grant"), h.Y)).toBe(2);
      expect(await tx((t) => t.exists("grant", { userId: "u2" }))).toBe(true);
      expect(await tx((t) => t.exists("grant", { userId: "u9" }))).toBe(false);
      expect(await tx((t) => t.exists("grant", { userId: "u1", system: "Wiki" }))).toBe(false);
    });

    it("getMany: only this company's records that are there, oldest first", async () => {
      expect(ids(await tx((t) => t.getMany("grant", ["g-1", "a", "nope", "DEL", "Y-1", "a", "G-10"])))).toEqual(["G-10", "a", "g-1"]);
      expect(ids(await tx((t) => t.getMany("grant", ["G-10"]), h.Y))).toEqual(["G-10"]);
      expect(await tx((t) => t.getMany("grant", []))).toEqual([]);
    });

    it("a limit is refused, never cut; scan reads in batches, stops when asked, refuses past its maximum", async () => {
      await expect(tx((t) => t.find("grant", {}, { limit: 6 }))).rejects.toBeInstanceOf(WsTooLarge);
      expect(ids(await tx((t) => t.find("grant", {}, { limit: 7 })))).toEqual(ASC);
      const seen: string[][] = [];
      expect(await tx((t) => t.scan("grant", {}, (b) => { seen.push(ids(b)); }, { batch: 3 }))).toBe(7);
      expect(seen).toEqual([ASC.slice(0, 3), ASC.slice(3, 6), ASC.slice(6)]);
      const back: string[] = [];
      await tx((t) => t.scan("grant", {}, (b) => { back.push(...ids(b)); }, { batch: 2, order: "desc" }));
      expect(back).toEqual([...ASC].reverse());
      let calls = 0;
      expect(await tx((t) => t.scan("grant", {}, () => { calls++; return false; }, { batch: 3 }))).toBe(3); expect(calls).toBe(1);
      await expect(tx((t) => t.scan("grant", {}, () => undefined, { batch: 3, max: 6 }))).rejects.toBeInstanceOf(WsTooLarge);
      expect(await tx((t) => t.scan("grant", {}, () => undefined, { batch: 3, max: 7 }))).toBe(7);
      expect(await tx((t) => t.scan("grant", { userId: "nobody" }, () => { throw new Error("never called"); }))).toBe(0);
    });

    it("a scan keeps its place while the batches it read are changed", async () => {
      const got: string[] = [];
      await tx(async (t) => { await t.scan<{ level: string }>("grant", { system: { in: ["HR", "Wiki", "vault"] } }, async (b) => { for (const r of b) { got.push(r.id); await t.update("grant", r.id, { ...r.data, level: r.data.level ?? "Read" }, r.version); } }, { batch: 1 }); throw new Error("roll back"); }).catch(() => undefined);
      expect(got).toEqual(["B", "G-9", "a", "X1", "Z"]);
    });

    it("every record carries _v and _stamps", async () => {
      const all = await tx(async (t) => { const out: Rec[] = [...await t.getMany("grant", ["a"]), ...await t.find("grant", { userId: "u1" })]; await t.scan("grant", { userId: "u3" }, (b) => { out.push(...b); }); return out; });
      expect(all).toHaveLength(4);
      for (const r of all) expect(r.data).toEqual(expect.objectContaining({ _v: expect.any(Number), _stamps: expect.objectContaining({ createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) }) }));
    });

    it("audit entries name records read through several targeted reads in one unit of work (the reads add up)", async () => {
      await tx(async (t) => {
        await t.find("grant", { userId: "u1" }); await t.scan("grant", { userId: "u2" }, () => undefined); await t.getMany("grant", ["Z"]);
        await t.audit("access.revoked", "Someone → Vault (Admin); G-10; offboarding", "Access");
        await t.audit("access.revoked", "Someone → Vault (Write); g-1; offboarding", "Access");
        await t.audit("access.revoked", "Someone → Wiki (admin-ro); Z; offboarding", "Access");
      });
      expect((await h.audits(h.X.tenantId, "access.revoked")).slice(-3)).toEqual([{ recordKind: "grant", recordId: "G-10" }, { recordKind: "grant", recordId: "g-1" }, { recordKind: "grant", recordId: "Z" }]);
    });

    it("refuses a field outside the registry and values of the wrong type (a programming error: the unit of work fails, nothing is read)", async () => {
      for (const where of [{ tier: "Admin" }, { "userId') or true --": "x" }, { userId: { in: [] } }, { userId: 7 }, { adminLike: "true" }, { actions: null }, { userId: { contains: "u1" } }] as never[])
        await expect(tx((t) => t.find("grant", where))).rejects.toThrow(); // the stand-in says why (wsReads.test.ts); the database's unit of work reports "db.tx"
      await expect(tx((t) => t.find("contractor", { userId: "u1" } as never))).rejects.toThrow();
      await expect(tx((t) => t.count("Grant; drop"))).rejects.toThrow();
      expect(await tx((t) => t.count("grant"))).toBe(7); // nothing changed
    });

    /* ---------- paging phase 1b: ranges, fields one level down, lower-cased names, the reviewed predicates, and a scan that resumes ---------- */
    it("phase 1b: number ranges; a missing value, JSON null or a number written as text is never in a range", async () => {
      await h.ws.tx(h.X, h.t0 + 5, async (t) => {
        for (const [id, data] of [["D1", { until: 100, fromId: "u1" }], ["D2", { until: 200.5 }], ["D3", { until: "150" }], ["D4", { until: null }], ["D5", {}],
          ["D6", { until: 1_800_000_000_000, endedLogged: true }], ["D7", { until: -5, endedLogged: "true" }], ["D8", { until: 300, endedLogged: false, revokedAt: 0 }]] as const) await t.insert("delegation", id, data);
      });
      expect(ids(await tx((t) => t.find("delegation", { until: { lte: 200.5 } })))).toEqual(["D1", "D2", "D7"]);
      expect(ids(await tx((t) => t.find("delegation", { until: { gt: 100, lt: 300 } })))).toEqual(["D2"]);
      expect(ids(await tx((t) => t.find("delegation", { until: { gte: 1_800_000_000_000 } })))).toEqual(["D6"]);
      expect(ids(await tx((t) => t.find("delegation", { until: null })))).toEqual(["D3", "D4", "D5"]);
      expect(ids(await tx((t) => t.find("delegation", { endedLogged: true })))).toEqual(["D6", "D7"]); // the text the database reads is "true"
      expect(ids(await tx((t) => t.find("delegation", { endedLogged: false, until: { lte: 300 } })))).toEqual(["D1", "D2", "D8"]);
      expect(await tx((t) => t.count("delegation", { until: { gt: -10 }, fromId: "u1" }))).toBe(1);
    });

    it("phase 1b: text ranges in code-point order (as collate \"C\"), a field one level down, and the reviewed predicates", async () => {
      await h.ws.tx(h.Y, h.t0 + 5, async (t) => {
        for (const [id, data] of [["A1", { status: "Accepted", acceptance: { until: "2027-01-31" } }], ["A2", { acceptance: { until: "2026-12-31", expiredLogged: true } }],
          ["A3", { acceptance: { until: "2027-02-01", expiredLogged: "true" } }], ["A4", { acceptance: { until: "Z" } }], ["A5", { acceptance: { until: "a" } }], ["A6", { acceptance: "2026-01-01" }],
          ["A7", { pendingAcceptance: { by: "x" } }], ["A8", { pendingAcceptance: null }], ["A9", { pendingAcceptance: [1] }]] as const) await t.insert("risk", id, data);
      });
      const y = <T,>(work: (t: WsTx) => Promise<T>) => tx(work, h.Y);
      expect(ids(await y((t) => t.find("risk", { acceptanceUntil: { lt: "2027-02-01" } })))).toEqual(["A1", "A2"]);
      expect(ids(await y((t) => t.find("risk", { acceptanceUntil: { gte: "Z" } })))).toEqual(["A4", "A5"]); // "Z" before "a" by code point
      expect(ids(await y((t) => t.find("risk", { acceptanceUntil: { gt: "2027", lte: "2027-12" } })))).toEqual(["A1", "A3"]);
      expect(ids(await y((t) => t.find("risk", { acceptanceUntil: null, status: { not: "x" } })))).toEqual(["A6", "A7", "A8", "A9"]);
      expect(ids(await y((t) => t.find("risk", { acceptanceLogged: true })))).toEqual(["A2", "A3"]);
      expect(ids(await y((t) => t.find("risk", { pendingAcceptance: true })))).toEqual(["A7"]);
      expect(ids(await y((t) => t.find("risk", { pendingAcceptance: false })))).toEqual(["A8", "A9"]);
      expect(await y((t) => t.count("risk", { pendingAcceptance: null }))).toBe(6);
      await h.ws.tx(h.X, h.t0 + 6, async (t) => {
        for (const [id, data] of [["E1", { review: { status: "Accepted" }, controls: ["C-1", "C-2"], attachments: [{ id: "f" }] }], ["E2", { review: { status: "Rejected" }, controls: ["C-2"], attachments: [] }], ["E3", { review: ["Accepted"], controls: "C-1" }],
          ["E4", { review: null, controls: [] }], ["E5", { review: { status: 5 }, controls: [{ id: "C-1" }] }]] as const) await t.insert("evidence", id, data);
        for (const [id, data] of [["K1", { exceptions: [{ expiryLogged: true }] }], ["K2", { exceptions: [{ expiryLogged: true }, { id: "x" }] }], ["K3", { exceptions: [] }], ["K4", { exceptions: { a: 1 } }],
          ["K5", { archived: { by: "x" } }], ["K6", { exceptions: ["text"], archived: ["x"] }], ["K7", { exceptions: [{ expiryLogged: "true" }], archived: null }], ["K8", { exceptions: [{ expiryLogged: false }] }]] as const) await t.insert("control", id, data);
        for (const [id, data] of [["P1", { exceptions: [{ status: "Pending" }] }], ["P2", { exceptions: [{ status: "Approved" }, { status: "Pending" }] }], ["P3", { exceptions: [{ status: "pending" }] }],
          ["P4", { exceptions: "Pending" }], ["P5", {}]] as const) await t.insert("policy", id, data);
        for (const [id, data] of [["R1", { notified: { reminder: 123 } }], ["R2", { notified: { reminder: null } }], ["R3", { notified: {} }], ["R4", {}], ["R5", { notified: { reminder: {} } }], ["R6", { notified: [1] }]] as const)
          await t.insert("evidence-request", id, data);
      });
      expect(ids(await tx((t) => t.find("evidence", { reviewStatus: "Accepted" })))).toEqual(["E1"]);
      // BP-019 and BP-017: evidence by its named reviewer; contractors by sponsor and by address
      await tx(async (t) => {
        for (const [id, data] of [["E8", { review: { status: "Pending review" }, reviewer: { userId: "u-r" } }], ["E9", { review: { status: "Accepted" }, reviewer: { userId: "u-r" } }], ["E10", { review: { status: "Pending review" }, reviewer: "u-r" }]] as const) await t.insert("evidence", id, data);
        await t.insert("contractor", "BP-1", { id: "BP-1", name: "Sam", sponsorId: "u-r", email: "sam@partner.example" }); await t.insert("contractor", "BP-2", { id: "BP-2", name: "Old" });
      });
      expect(ids(await tx((t) => t.find("evidence", { reviewerId: "u-r", reviewStatus: "Pending review" })))).toEqual(["E8"]);
      expect(ids(await tx((t) => t.find("contractor", { sponsorId: "u-r" })))).toEqual(["BP-1"]); expect(ids(await tx((t) => t.find("contractor", { email: "sam@partner.example" })))).toEqual(["BP-1"]);
      await tx(async (t) => { for (const [k, id] of [["evidence", "E8"], ["evidence", "E9"], ["evidence", "E10"], ["contractor", "BP-1"], ["contractor", "BP-2"]] as const) { const r = (await t.get(k, id))!; await t.remove(k, id, r.version); } });
      expect(ids(await tx((t) => t.find("evidence", { reviewStatus: null })))).toEqual(["E3", "E4"]); // not an object: null, as ->> reads it
      expect(ids(await tx((t) => t.find("evidence", { reviewStatus: "5" })))).toEqual(["E5"]);
      expect(ids(await tx((t) => t.find("evidence", { controls: { contains: ["C-1"] } })))).toEqual(["E1"]);
      expect(ids(await tx((t) => t.find("evidence", { controls: { contains: ["C-2"] }, reviewStatus: { not: "Accepted" } })))).toEqual(["E2"]);
      expect(ids(await tx((t) => t.find("control", { exceptionOpen: true })))).toEqual(["K2", "K6", "K8"]);
      expect(ids(await tx((t) => t.find("control", { exceptionOpen: false })))).toEqual(["K1", "K3", "K4", "K5", "K7"]);
      // BP-015 (only an object marks an archived control) and BP-016 (no list of files, or an empty one)
      expect(ids(await tx((t) => t.find("control", { archived: true })))).toEqual(["K5"]); expect(await tx((t) => t.count("control", { archived: false }))).toBe(7);
      expect(ids(await tx((t) => t.find("evidence", { noFile: true })))).toEqual(["E2", "E3", "E4", "E5"]); expect(ids(await tx((t) => t.find("evidence", { noFile: false })))).toEqual(["E1"]);
      expect(ids(await tx((t) => t.find("policy", { pendingException: true })))).toEqual(["P1", "P2"]);
      expect(ids(await tx((t) => t.find("evidence-request", { reminderSent: true })))).toEqual(["R1", "R5"]);
      expect(ids(await tx((t) => t.find("evidence-request", { reminderSent: false })))).toEqual(["R2", "R3", "R4", "R6"]);
    });

    it("phase 1b: lower-cased names compare with a lower-cased value", async () => {
      await h.ws.tx(h.X, h.t0 + 7, async (t) => {
        for (const [id, data] of [["V1", { name: "Acme Cloud" }], ["V2", { name: "ACME CLOUD" }], ["V3", { name: "acme  cloud" }], ["V4", { name: 42 }], ["V5", {}]] as const) await t.insert("vendor", id, data);
      });
      expect(ids(await tx((t) => t.find("vendor", { nameLower: "acme cloud" })))).toEqual(["V1", "V2"]);
      expect(ids(await tx((t) => t.find("vendor", { nameLower: "42" })))).toEqual(["V4"]);
      expect(ids(await tx((t) => t.find("vendor", { nameLower: null })))).toEqual(["V5"]);
      expect(await tx((t) => t.exists("vendor", { nameLower: "Acme Cloud" }))).toBe(false); // the value is compared as given
    });

    it("the remaining checks' fields: the built-in assistant, names without case, export allowances and an incident's closing time", async () => {
      await h.ws.tx(h.X, h.t0 + 8, async (t) => {
        for (const [id, data] of [["AI-1", { name: "Selvara AI Assistant", builtin: "assistant", status: "Archived" }], ["AI-2", { name: "Selvara AI Assistant", builtin: "assistant", status: "In review" }],
          ["AI-3", { name: "Copilot Reviewer", status: "Approved" }], ["AI-4", { name: "copilot reviewer", builtin: null }], ["AI-5", { builtin: "Assistant" }]] as const) await t.insert("ai-system", id, data);
        for (const [id, data] of [["SH-1", { name: "ChatGPT" }], ["SH-2", { name: "chatgpt" }], ["SH-3", { name: ["ChatGPT"] }]] as const) await t.insert("ai-shadow", id, data);
        for (const [id, data] of [["F1", { status: "Allowed", requesterId: "u1" }], ["F2", { status: "Allowed", requesterId: "u2" }], ["F3", { status: "Used", requesterId: "u1" }],
          ["F4", { status: "allowed", requesterId: "u1" }], ["F5", { requesterId: "u1" }]] as const) await t.insert("export-flag", id, data);
        for (const [id, data] of [["I1", { closedAt: 1_800_000_000_000 }], ["I2", {}], ["I3", { closedAt: null }], ["I4", { closedAt: "2027-01-01" }], ["I5", { closedAt: 0 }]] as const) await t.insert("incident", id, data);
      });
      expect(ids(await tx((t) => t.find("ai-system", { builtin: "assistant", status: { not: "Archived" } })))).toEqual(["AI-2"]);
      expect(ids(await tx((t) => t.find("ai-system", { builtin: "assistant" })))).toEqual(["AI-1", "AI-2"]); // exact text, case included
      expect(ids(await tx((t) => t.find("ai-system", { builtin: null })))).toEqual(["AI-3", "AI-4"]); // missing and JSON null
      expect(ids(await tx((t) => t.find("ai-system", { nameLower: "copilot reviewer" })))).toEqual(["AI-3", "AI-4"]);
      expect(ids(await tx((t) => t.find("ai-shadow", { nameLower: "chatgpt" })))).toEqual(["SH-1", "SH-2"]); // a list is never a name
      expect(await tx((t) => t.count("ai-shadow", { nameLower: null }))).toBe(0);
      expect(ids(await tx((t) => t.find("export-flag", { status: "Allowed", requesterId: "u1" })))).toEqual(["F1"]);
      expect(await tx((t) => t.count("export-flag", { status: "Allowed" }))).toBe(2);
      expect(ids(await tx((t) => t.find("incident", { closedAt: null })))).toEqual(["I2", "I3", "I4"]); // missing, JSON null, or not a number
      expect(ids(await tx((t) => t.find("incident", { closedAt: { gte: 0 } })))).toEqual(["I1", "I5"]);
    });

    it("incidents: a row of release 0.9.0 and earlier, without a status, filters as asIncident reads it, and the scope is the rule of who sees one", async () => {
      const T = h.t0; const rows: [string, Record<string, unknown>][] = [
        ["INC-901", { id: "INC-901", summary: "Old open clock", startedAt: T - 10, startedBy: "Ann", startedById: "iu1", deadline: T + 48 }],
        ["INC-902", { id: "INC-902", summary: "Old closed clock", startedAt: T - 20, startedBy: "Ann", startedById: "iu1", deadline: T - 1, closedAt: T - 5, closedBy: "Ann", outcome: "Sorted out" }],
        ["INC-903", { id: "INC-903", title: "Lost laptop", status: "Reported", reporterId: "iu2", reportedAt: T, restricted: false, leadId: null, accessIds: [], nextDueAt: null, needsDecision: false }],
        ["INC-904", { id: "INC-904", title: "Payroll file", status: "Triage", severity: "High", reporterId: "iu2", reportedAt: T - 3, restricted: true, leadId: "iu3", accessIds: ["iu4"], nextDueAt: T + 7, needsDecision: true, links: [{ kind: "risk", id: "RK-1", name: "x" }] }],
        ["INC-905", { id: "INC-905", title: "Mail outage", status: "Closed", reporterId: "iu1", reportedAt: T - 9, closedAt: T, restricted: false, leadId: "iu3", accessIds: ["iu5"], nextDueAt: null, needsDecision: false }],
        // the previous release wrote a closing time on an open row of the new shape: it stays open
        ["INC-906", { id: "INC-906", title: "Left open", status: "Investigating", reporterId: "iu1", reportedAt: T - 2, closedAt: T, leadId: "iu3", restricted: "true", deadline: T + 1 }],
      ];
      await h.ws.tx(h.X, h.t0 + 9, async (t) => { for (const [id, d] of rows) await t.insert("incident", id, d); await t.insert("incident-notice", "INC-904.n1", { incidentId: "INC-904", status: "Due", dueAt: T + 7 });
        await t.insert("incident-event", "INC-904.e1", { incidentId: "INC-904", at: T }); await t.insert("incident-decision", "INC-904.d1", { incidentId: "INC-904" }); await t.insert("incident-rule", "NR-901", { status: "In force" }); });
      const inc = async (w: Where) => ids(await tx((t) => t.find("incident", w))).filter((id) => id.startsWith("INC-9"));
      expect(await inc({ status: "Investigating" })).toEqual(["INC-901", "INC-906"]); expect(await inc({ status: "Closed" })).toEqual(["INC-902", "INC-905"]);
      expect(await inc({ title: { has: "clock" } })).toEqual(["INC-901", "INC-902"]); expect(await inc({ reporterId: "iu1" })).toEqual(["INC-901", "INC-902", "INC-905", "INC-906"]);
      expect(await inc({ reportedAt: { lte: T - 9 } })).toEqual(["INC-901", "INC-902", "INC-905"]); expect(await inc({ nextDueAt: { gte: T } })).toEqual(["INC-901", "INC-904"]);
      expect(await inc({ needsDecision: true })).toEqual(["INC-901", "INC-904"]); expect(await inc({ restricted: true })).toEqual(["INC-904", "INC-906"]);
      expect(await inc({ links: { contains: [{ kind: "risk", id: "RK-1" }] } })).toEqual(["INC-904"]);
      const reads = async (w: Where) => ids(await tx((t) => t.find("incident", w))); // every row the contract wrote, by the pure rules and by the store
      const all = await tx((t) => t.find<Record<string, unknown>>("incident", {}));
      for (const p of [{ id: "iu1", role: "admin" }, { id: "iu9", role: "owner" }, { id: "iu4", role: "owner" }, { id: "iu3", role: "analyst" }, { id: "iu5", role: "employee" }, { id: "iu2", role: "employee" }, { id: "iu5", role: "auditor" }])
        expect(incidentScope(p) ? await reads(incidentScope(p)!) : [], p.role + p.id).toEqual(ids(all.filter((x) => seesIncident(p, asIncident(x.data)))));
      for (const tab of [...INCIDENT_TABS, "All"]) expect(await reads(tabWhere(tab, T)), tab).toEqual(ids(all.filter((x) => inTab(asIncident(x.data), tab, T))));
      const kpis = incidentKpis(all.map((x) => asIncident(x.data)), T);
      for (const [k, w] of Object.entries(kpiWheres(T))) expect((await reads(w)).length, k).toBe(kpis[k as IncidentKpi]);
      expect(ids(await tx((t) => t.find("incident-notice", { incidentId: "INC-904", status: { in: ["Due", "Waiting for decision"] }, dueAt: { lte: T + 7 } })))).toEqual(["INC-904.n1"]);
      expect(ids(await tx((t) => t.find("incident-event", { incidentId: "INC-904", at: { gte: T } })))).toEqual(["INC-904.e1"]); expect(ids(await tx((t) => t.find("incident-decision", { incidentId: "INC-904" })))).toEqual(["INC-904.d1"]);
      expect(ids(await tx((t) => t.find("incident-rule", { status: { not: "Retired" } })))).toEqual(["NR-901"]);
    });

    it("My Work's fields: a test's pending Pass, who collected evidence, a questionnaire's state and people, an answer's verification, a commitment's state", async () => {
      await h.ws.tx(h.X, h.t0 + 9, async (t) => {
        for (const [id, data] of [["WT1", { pending: { byId: "u1" } }], ["WT2", {}], ["WT3", { pending: null }], ["WT4", { pending: "yes" }], ["WT5", { pending: [] }]] as const) await t.insert("test", id, data);
        for (const [id, data] of [["WE1", { byId: "wu1", review: { status: "Rejected" } }], ["WE2", { byId: "wu2", review: { status: "Rejected" } }], ["WE3", { byId: "wu1", review: { status: "Accepted" } }], ["WE4", { byId: "wu1" }]] as const) await t.insert("evidence", id, data);
        for (const [id, data] of [["WQ1", { status: "Complete", assignees: [{ id: "u1", name: "One" }] }], ["WQ2", { status: "In progress", assignees: [{ id: "u2", name: "Two" }, { id: "u1", name: "One" }] }], ["WQ3", { assignees: [{ id: "u1", name: "One" }] }], ["WQ4", { status: "In progress" }], ["WQ5", { status: "In progress", assignees: [] }]] as const) await t.insert("questionnaire", id, data);
        for (const [id, data] of [["WA1", { verified: true }], ["WA2", { verified: false }], ["WA3", {}], ["WA4", { verified: null }]] as const) await t.insert("answer", id, data);
        for (const [id, data] of [["WC1", { status: "Review" }], ["WC2", { status: "OK" }], ["WC3", {}]] as const) await t.insert("commitment", id, data);
      });
      const w = (xs: Rec[]) => ids(xs).filter((id) => /^W[A-Z]\d$/.test(id));
      expect(w(await tx((t) => t.find("test", { pending: true })))).toEqual(["WT1"]); expect(w(await tx((t) => t.find("test", { pending: false })))).toEqual(["WT2", "WT3", "WT4", "WT5"]);
      expect(w(await tx((t) => t.find("evidence", { reviewStatus: "Rejected", byId: "wu1" })))).toEqual(["WE1"]);
      expect(w(await tx((t) => t.find("questionnaire", { status: { not: "Complete" }, assignees: { contains: [{ id: "u1" }] } })))).toEqual(["WQ2", "WQ3"]);
      expect(w(await tx((t) => t.find("answer", { verified: false })))).toEqual(["WA2", "WA3", "WA4"]); expect(w(await tx((t) => t.find("commitment", { status: "Review" })))).toEqual(["WC1"]);
    });

    it("a sequence is read without taking a number, and a person's own access requests are found", async () => {
      expect(await h.ws.tx(h.X, h.t0 + 9, async (t) => {
        const seen = [await t.counted("counted-check"), await t.next("counted-check", 0), await t.next("counted-check", 0), await t.counted("counted-check"), await t.counted("counted-check")];
        for (const [id, requesterId] of [["AR-901", "u1"], ["AR-902", "u2"], ["AR-903", "u1"]] as const) await t.insert("access-request", id, { id, requesterId });
        return seen;
      })).toEqual([0, 1, 2, 2, 2]);
      expect(ids(await tx((t) => t.find("access-request", { requesterId: "u1" })))).toEqual(["AR-901", "AR-903"]);
    });

    it("phase 1b: a scan resumes after a record's cursor, either way, and refuses a cursor that is not one", async () => {
      const from = await tx(async (t) => cursorOf((await t.getMany("grant", ["G-9"]))[0]));
      expect(from).toEqual({ createdMs: h.t0 + 1, id: "G-9" });
      const got: string[] = []; await tx((t) => t.scan("grant", {}, (b) => { got.push(...ids(b)); }, { batch: 2, after: from }));
      expect(got).toEqual(ASC.slice(3));
      const back: string[] = []; await tx((t) => t.scan("grant", {}, (b) => { back.push(...ids(b)); }, { order: "desc", after: from }));
      expect(back).toEqual(["G-10", "B"]);
      const gap: string[] = []; await tx((t) => t.scan("grant", {}, (b) => { gap.push(...ids(b)); }, { after: { createdMs: h.t0 + 2, id: "Y" } })); // a record that is not there
      expect(gap).toEqual(["Z", "g-1"]);
      for (const bad of [{ createdMs: Number.NaN, id: "a" }, { createdMs: 1.5, id: "a" }, { createdMs: 1, id: "" }]) await expect(tx((t) => t.scan("grant", {}, () => undefined, { after: bad }))).rejects.toThrow();
    });

    it("phase 1b: refuses a range on a field that takes none, a bound of the wrong type, and more than two bounds", async () => {
      for (const [kind, where] of [["control", { exceptionOpen: { gt: 1 } }], ["evidence", { controls: { lt: "x" } }], ["delegation", { until: { lt: "5" } }], ["delegation", { until: 5 }], ["delegation", { until: { in: ["5"] } }],
        ["risk", { acceptanceUntil: { lt: 5 } }], ["risk", { acceptanceUntil: { gt: "a", lt: "b", gte: "c" } }], ["risk", { acceptanceUntil: { gt: "a", other: "b" } }], ["delegation", { until: { lt: Number.POSITIVE_INFINITY } }]] as const)
        await expect(tx((t) => t.find(kind, where as never))).rejects.toThrow();
    });

    /* ---------- paging phase 2: pages, grouped counts, lists of conditions, search, the row's id, computed fields, read-only units of work ---------- */
    it("phase 2: pages by (created, id) either way, ties in code-point order; the next page starts after the last row; nothing skipped or repeated", async () => {
      const walk = async (sort: "asc" | "desc", limit: number, where: Where = {}, a = h.X) => {
        const seen: string[][] = []; let after: ScanCursor | null = null;
        for (let i = 0; i < 20; i++) { const from = after; const p: Page<Record<string, unknown>> = await tx((t) => t.page("grant", where, { limit, after: from, sort }), a); seen.push(ids(p.rows)); after = p.next; if (!after) break; }
        return seen;
      };
      const DESC = [...ASC].reverse();
      expect(await walk("asc", 3)).toEqual([ASC.slice(0, 3), ASC.slice(3, 6), ASC.slice(6)]);
      expect(await walk("desc", 3)).toEqual([DESC.slice(0, 3), DESC.slice(3, 6), DESC.slice(6)]);
      expect(await walk("asc", 7)).toEqual([ASC]); // exactly one page: no next page
      expect(await walk("asc", 2, { userId: "u1" })).toEqual([["G-10", "G-9"]]);
      expect(await walk("asc", 50, {}, h.Y)).toEqual([["G-10", "Y-1"]]); // another company's own; the removed record never
      const first = await tx((t) => t.page("grant", {}, { limit: 3 }));
      expect(first.next).toEqual({ createdMs: h.t0 + 1, id: "G-9" });
      for (const r of first.rows) expect(r.data).toEqual(expect.objectContaining({ _v: expect.any(Number), _stamps: expect.any(Object) })); // record versions kept
    });

    it("phase 2: a page's size is clamped to 1..100 (default 50), and a cursor that is not a record's place is refused", async () => {
      expect(PAGE_DEFAULT).toBe(50); expect(PAGE_MAX).toBe(100);
      expect(ids((await tx((t) => t.page("grant", {}, { limit: 0 }))).rows)).toEqual(ASC.slice(0, 1));
      expect(ids((await tx((t) => t.page("grant", {}, { limit: Number.NaN }))).rows)).toEqual(ASC);
      expect(ids((await tx((t) => t.page("grant", {}, { limit: 10_000 }))).rows)).toEqual(ASC);
      for (const bad of [{ createdMs: Number.NaN, id: "a" }, { createdMs: 1.5, id: "a" }, { createdMs: 1, id: "" }, { createdMs: 1, id: "x".repeat(161) }]) await expect(tx((t) => t.page("grant", {}, { after: bad }))).rejects.toThrow();
      await expect(tx((t) => t.page("Grant; drop", {}))).rejects.toThrow();
      await expect(tx((t) => t.page("grant", { tier: "x" } as never))).rejects.toThrow();
    });

    it("phase 2: $and and $or lists (a request's conditions are added to a scope, never replace it), notIn, and has (case-insensitive, never a pattern)", async () => {
      expect(ids(await tx((t) => t.find("grant", { $or: [{ userId: "u1" }, { system: "Wiki" }] })))).toEqual(["G-10", "G-9", "X1", "Z"]);
      expect(ids(await tx((t) => t.find("grant", { userId: "u1", $or: [{ system: "vault" }, { system: "Wiki" }] })))).toEqual(["G-9"]);
      expect(ids(await tx((t) => t.find("grant", { $and: [{ userId: "u1" }, { userId: { not: "u1" } }] })))).toEqual([]); // the scope stays
      expect(ids(await tx((t) => t.find("grant", { $or: [{}, { userId: "u9" }] })))).toEqual(ASC); // an empty where holds
      expect(ids(await tx((t) => t.find("grant", { $or: [{ $and: [{ userId: "u2" }, { system: "HR" }] }, { userId: "u3" }] })))).toEqual(["a", "X1"]);
      expect(ids(await tx((t) => t.find("grant", { userId: { notIn: ["u1", "u2"] } })))).toEqual(["B", "X1", "Z"]); // missing and null are none of them
      expect(ids(await tx((t) => t.find("grant", { system: { has: "VAU" } })))).toEqual(["G-10", "G-9", "g-1"]);
      expect(ids(await tx((t) => t.find("grant", { level: { has: "admin" } })))).toEqual(["B", "G-10", "a", "Z"]);
      for (const x of ["%", "_", "V%t", "\\", "'"]) expect(ids(await tx((t) => t.find("grant", { system: { has: x } })))).toEqual([]); // plain characters, never a LIKE pattern
      expect(await tx((t) => t.count("grant", { $or: [{ system: { has: "wiki" } }, { level: { has: "WRITE" } }] }))).toBe(3);
      expect(ids(await tx((t) => t.find("grant", { $or: [{ userId: "u1" }, { userId: "u2" }] }), h.Y))).toEqual(["G-10", "Y-1"]);
      for (const where of [{ $or: [] }, { $and: "x" }, { $or: [null] }, { system: { has: "" } }, { system: { has: "x".repeat(101) } }, { system: { notIn: [] } }, { adminLike: { has: "t" } },
        { $or: Array.from({ length: 25 }, () => ({ userId: "u1" })) }, { $or: [{ $or: [{ $or: [{ $or: [{ $or: [{ userId: "u1" }] }] }] }] }] }] as never[])
        await expect(tx((t) => t.find("grant", where))).rejects.toThrow();
    });

    it("phase 2: grouped counts by a reviewed field, in one order (missing, false, true, then texts by code point)", async () => {
      expect(await tx((t) => t.countBy("grant", {}, "system"))).toEqual([{ value: "HR", n: 2 }, { value: "Vault", n: 2 }, { value: "Wiki", n: 2 }, { value: "vault", n: 1 }]);
      expect(await tx((t) => t.countBy("grant", {}, "userId"))).toEqual([{ value: null, n: 2 }, { value: "u1", n: 2 }, { value: "u2", n: 2 }, { value: "u3", n: 1 }]);
      expect(await tx((t) => t.countBy("grant", {}, "adminLike"))).toEqual([{ value: null, n: 1 }, { value: false, n: 2 }, { value: true, n: 4 }]);
      expect(await tx((t) => t.countBy("grant", { system: { in: ["Vault", "vault"] } }, "userId"))).toEqual([{ value: "u1", n: 2 }, { value: "u2", n: 1 }]);
      expect(await tx((t) => t.countBy("grant", {}, "userId"), h.Y)).toEqual([{ value: "u1", n: 2 }]);
      expect(await tx((t) => t.countBy("grant", { userId: "nobody" }, "system"))).toEqual([]);
      for (const [kind, field] of [["grant", "tier"], ["risk", "actions"], ["risk", "l"], ["grant", "__proto__"], ["grant", "w.id"]] as const) await expect(tx((t) => t.countBy(kind, {}, field))).rejects.toThrow();
    });

    it("phase 2: several named counts in one read, each within the scope; the names never matter to the statement", async () => {
      const named = { vault: { system: "Vault" }, "x') or true --": { userId: null }, admins: { adminLike: true }, none: { userId: "nobody" }, all: {}, either: { $or: [{ userId: "u3" }, { system: "HR" }] } };
      expect(await tx((t) => t.countMany("grant", {}, named))).toEqual({ total: 7, counts: { vault: 2, "x') or true --": 2, admins: 4, none: 0, all: 7, either: 3 } });
      expect(await tx((t) => t.countMany("grant", { userId: "u1" }, named))).toEqual({ total: 2, counts: { vault: 1, "x') or true --": 0, admins: 1, none: 0, all: 2, either: 0 } });
      expect(await tx((t) => t.countMany("grant", {}, named), h.Y)).toEqual({ total: 2, counts: { vault: 2, "x') or true --": 0, admins: 2, none: 0, all: 2, either: 0 } });
      expect(await tx((t) => t.countMany("grant", {}, {}))).toEqual({ total: 7, counts: {} });
      // the same count asked twice (a KPI that is also a tab) and a count with no conditions: each answered as if asked alone
      const twice = { a: { system: "Vault" }, b: { adminLike: true }, again: { system: "Vault" }, all: {}, b2: { adminLike: true } };
      expect(await tx((t) => t.countMany("grant", { userId: "u1" }, twice))).toEqual({ total: 2, counts: { a: 1, b: 1, again: 1, all: 2, b2: 1 } });
      await expect(tx((t) => t.countMany("grant", {}, { a: { system: "Vault" }, b: { system: "Vault", tier: "x" } } as never))).rejects.toThrow();
      await expect(tx((t) => t.countMany("grant", {}, Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`k${i}`, {}]))))).rejects.toThrow();
      await expect(tx((t) => t.countMany("grant", {}, { bad: { tier: "x" } } as never))).rejects.toThrow();
    });

    it("phase 2: the row's own id, an issue's due day, and a risk's current likelihood, impact and rating band (as the register computes them)", async () => {
      await h.ws.tx(h.X, h.t0 + 5, async (t) => {
        for (const [id, data] of [["Q2", { name: "b" }], ["Q1", { id: "other", name: "a" }]] as const) await t.insert("evidence", id, data);
        for (const [id, data] of [["I1", { dueDate: "2026-12-01" }], ["I2", { dueDate: "2026-12-05" }], ["I3", { dueDate: "2027-01-20" }], ["I4", { dueDate: "soon" }], ["I5", {}], ["I6", { dueDate: 20261201 }],
          ["I7", { dueDate: "2026-12-05T10:00" }]] as const) await t.insert("issue", id, data);
        for (const [id, data] of [["P1", { l: 5, i: 5, cl: 4, ci: 5, rl: 1, ri: 1 }], ["P2", { l: 4, i: 4, rl: 2, ri: 2 }], ["P3", { l: 3, i: 4, cl: 0, ci: 2, rl: 1, ri: 1 }], ["P4", { l: 1, i: 1, rl: 0, ri: 0 }],
          ["P5", { l: "5", i: 5 }], ["P6", { l: 5, i: 4, cl: 4, ci: 4, rl: 2, ri: 2 }], ["P7", { l: 5, i: 5, cl: null, ci: null, rl: 5, ri: 5 }]] as const) await t.insert("risk", id, data);
      });
      expect(ids(await tx((t) => t.find("evidence", { rowId: { in: ["Q2", "Q1", "other", "nope"] } })))).toEqual(["Q1", "Q2"]); // the row's id, not its data's
      expect(ids(await tx((t) => t.find("evidence", { rowId: "Q1" })))).toEqual(["Q1"]);
      expect(ids(await tx((t) => t.find("evidence", { rowId: "Q1" }), h.Y))).toEqual([]);
      expect(ids(await tx((t) => t.find("issue", { dueIsDay: true, dueDate: { lt: "2026-12-03" } })))).toEqual(["I1"]);
      expect(ids(await tx((t) => t.find("issue", { dueIsDay: true, dueDate: { gt: "2026-12-03", lte: "2026-12-10" } })))).toEqual(["I2"]);
      expect(ids(await tx((t) => t.find("issue", { dueIsDay: false })))).toEqual(["I4", "I5", "I6", "I7"]);
      const mine = (xs: Rec[]) => ids(xs).filter((x) => /^P\d$/.test(x)); // this test's risks
      const bands = await tx(async (t) => { const out: Record<string, string[]> = {}; for (const b of ["Extreme", "High", "Medium", "Low"]) out[b] = mine(await t.find("risk", { curBand: b })); return out; });
      expect(bands).toEqual({ Extreme: ["P1", "P7"], High: ["P6"], Medium: ["P2", "P3"], Low: ["P4", "P5"] });
      expect(await tx((t) => t.countBy("risk", { $or: [{ l: { gte: 1 } }, { i: { gte: 1 } }] }, "curBand"))).toEqual([{ value: "Extreme", n: 2 }, { value: "High", n: 1 }, { value: "Low", n: 2 }, { value: "Medium", n: 2 }]);
      expect(mine(await tx((t) => t.find("risk", { curL: { gte: 3, lte: 3 } })))).toEqual(["P2", "P3"]);
      expect(mine(await tx((t) => t.find("risk", { curI: { gte: 2, lte: 2 } })))).toEqual(["P3"]);
      expect(mine(await tx((t) => t.find("risk", { curL: null })))).toEqual(["P5"]);
    });

    it("phase 2: a read-only unit of work reads (no row lock) and refuses every write; nothing changes", async () => {
      const ro = <T,>(work: (t: WsTx) => Promise<T>) => h.ws.tx(h.X, h.t0 + 10_000, work, { readOnly: true });
      expect((await ro((t) => t.get("grant", "G-10")))?.id).toBe("G-10");
      expect(ids((await ro((t) => t.page("grant", {}, { limit: 2 }))).rows)).toEqual(ASC.slice(0, 2));
      expect(await ro((t) => t.count("grant"))).toBe(7);
      const writes: ((t: WsTx) => Promise<unknown>)[] = [
        (t) => t.insert("grant", "NEW", { id: "NEW" }), async (t) => { const r = (await t.get("grant", "Z"))!; await t.update("grant", "Z", { ...r.data, level: "Read" }, r.version); },
        async (t) => { const r = (await t.get("grant", "Z"))!; await t.remove("grant", "Z", r.version); }, (t) => t.next("grant", 0), (t) => t.audit("grant.read", "nothing"), (t) => t.notify(h.X.id, "hello"),
      ];
      for (const w of writes) await expect(ro(w)).rejects.toThrow();
      expect(ids(await tx((t) => t.find("grant", {})))).toEqual(ASC);
      expect((await tx((t) => t.get<{ level: string }>("grant", "Z")))?.data.level).toBe("admin-ro");
    });
  });
}
