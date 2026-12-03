import { beforeAll, describe, expect, it } from "vitest";
import { WsTooLarge, cursorOf, type Actor, type Rec, type WsStore, type WsTx } from "@/server/ws/store";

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
      for (const where of [{ level: "Admin" }, { "userId') or true --": "x" }, { userId: { in: [] } }, { userId: 7 }, { adminLike: "true" }, { actions: null }, { userId: { contains: "u1" } }] as never[])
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
        for (const [id, data] of [["E1", { review: { status: "Accepted" }, controls: ["C-1", "C-2"] }], ["E2", { review: { status: "Rejected" }, controls: ["C-2"] }], ["E3", { review: ["Accepted"], controls: "C-1" }],
          ["E4", { review: null, controls: [] }], ["E5", { review: { status: 5 }, controls: [{ id: "C-1" }] }]] as const) await t.insert("evidence", id, data);
        for (const [id, data] of [["K1", { exceptions: [{ expiryLogged: true }] }], ["K2", { exceptions: [{ expiryLogged: true }, { id: "x" }] }], ["K3", { exceptions: [] }], ["K4", { exceptions: { a: 1 } }],
          ["K5", {}], ["K6", { exceptions: ["text"] }], ["K7", { exceptions: [{ expiryLogged: "true" }] }], ["K8", { exceptions: [{ expiryLogged: false }] }]] as const) await t.insert("control", id, data);
        for (const [id, data] of [["P1", { exceptions: [{ status: "Pending" }] }], ["P2", { exceptions: [{ status: "Approved" }, { status: "Pending" }] }], ["P3", { exceptions: [{ status: "pending" }] }],
          ["P4", { exceptions: "Pending" }], ["P5", {}]] as const) await t.insert("policy", id, data);
        for (const [id, data] of [["R1", { notified: { reminder: 123 } }], ["R2", { notified: { reminder: null } }], ["R3", { notified: {} }], ["R4", {}], ["R5", { notified: { reminder: {} } }], ["R6", { notified: [1] }]] as const)
          await t.insert("evidence-request", id, data);
      });
      expect(ids(await tx((t) => t.find("evidence", { reviewStatus: "Accepted" })))).toEqual(["E1"]);
      expect(ids(await tx((t) => t.find("evidence", { reviewStatus: null })))).toEqual(["E3", "E4"]); // not an object: null, as ->> reads it
      expect(ids(await tx((t) => t.find("evidence", { reviewStatus: "5" })))).toEqual(["E5"]);
      expect(ids(await tx((t) => t.find("evidence", { controls: { contains: ["C-1"] } })))).toEqual(["E1"]);
      expect(ids(await tx((t) => t.find("evidence", { controls: { contains: ["C-2"] }, reviewStatus: { not: "Accepted" } })))).toEqual(["E2"]);
      expect(ids(await tx((t) => t.find("control", { exceptionOpen: true })))).toEqual(["K2", "K6", "K8"]);
      expect(ids(await tx((t) => t.find("control", { exceptionOpen: false })))).toEqual(["K1", "K3", "K4", "K5", "K7"]);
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
  });
}
