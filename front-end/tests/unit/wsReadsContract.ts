import { beforeAll, describe, expect, it } from "vitest";
import { WsTooLarge, type Actor, type Rec, type WsStore, type WsTx } from "@/server/ws/store";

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
  });
}
