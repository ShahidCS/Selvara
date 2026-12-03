import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStore } from "@/server/memory";
import type { Db, Tx } from "@/server/db";
import { MemoryWsStore, PgWsStore, WS_LIST_LIMIT, type Actor } from "@/server/ws/store";

/* Paging phase 0: a list cut at the store's limit (the oldest WS_LIST_LIMIT records of a kind) is logged for the operator, one structured line
   `ws.list.capped` per request and kind, with the kind, the company and the limit; never a value. The list itself is unchanged. Synthetic data. */
const X = "00000000-0000-4000-8000-0000000000a1";
const actor = (): Actor => ({ id: "00000000-0000-4000-8000-0000000000c3", name: "Alex Kim", role: "admin", tenantId: X, ip: "198.51.100.7" });
const T0 = 1_800_000_000_000;
const lines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>).filter((l) => l.event === "ws.list.capped");

afterEach(() => { vi.restoreAllMocks(); });

describe("paging phase 0: a capped list is logged", () => {
  it("in the stand-in: once per request and kind, with the kind, the company and the limit, never a value; the list is unchanged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const ws = new MemoryWsStore(new MemoryStore(() => T0));
    const rows = (ws as unknown as { rows: Map<string, unknown> }).rows;
    for (let i = 1; i <= WS_LIST_LIMIT + 1; i++) rows.set(`${X}\u0000grant\u0000G-${i}`, { tenantId: X, kind: "grant", id: `G-${i}`, data: { userId: `secret-person-${i}` }, version: 1, created: T0 + i });
    for (let i = 1; i <= 3; i++) rows.set(`${X}\u0000risk\u0000R-${i}`, { tenantId: X, kind: "risk", id: `R-${i}`, data: {}, version: 1, created: T0 + i });
    const a = actor(); const capped = new Set<string>(); a.capped = capped;
    const got = await ws.tx(a, T0 + 10_000, async (t) => [await t.list("grant"), await t.list("grant"), await t.list("risk")]);
    await ws.tx(a, T0 + 10_001, (t) => t.list("grant")); // the same request, another unit of work
    expect(got[0]).toHaveLength(WS_LIST_LIMIT); expect(got[0].at(-1)!.id).toBe(`G-${WS_LIST_LIMIT}`); expect(got[2]).toHaveLength(3);
    expect([...capped]).toEqual(["grant"]); // the export route's flag, as before
    expect(lines(warn)).toEqual([{ level: "warn", at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/), event: "ws.list.capped", kind: "grant", tenantId: X, limit: WS_LIST_LIMIT }]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret-person");
    await ws.tx(actor(), T0 + 20_000, (t) => t.list("grant")); // the next request logs again
    expect(lines(warn)).toHaveLength(2);
  });

  it("in the Postgres store: the same line when the database returned one more than the limit", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const row = (i: number) => ({ id: `G-${i}`, data: { userId: "secret-person" }, version: 1, created_ms: T0 + i, updated_ms: T0 + i, created_by: null, updated_by: null, created_name: null, updated_name: null });
    const many = Array.from({ length: WS_LIST_LIMIT + 1 }, (_, i) => row(i + 1)); const few = [row(1)];
    const db = { tx: async (_ctx: unknown, work: (q: Tx) => Promise<unknown>) => work({ query: async (text: string, values: unknown[] = []) => (/limit \$3/.test(text) && values[1] === "grant" ? many : few) } as Tx) } as unknown as Db;
    const ws = new PgWsStore(db, new MemoryStore(() => T0));
    const out = await ws.tx(actor(), T0, async (t) => [await t.list("grant"), await t.list("grant"), await t.list("risk")]);
    expect(out[0]).toHaveLength(WS_LIST_LIMIT); expect(out[2]).toHaveLength(1);
    expect(lines(warn)).toEqual([expect.objectContaining({ event: "ws.list.capped", kind: "grant", tenantId: X, limit: WS_LIST_LIMIT })]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret-person");
  });

  it("a list that fits is not logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const ws = new MemoryWsStore(new MemoryStore(() => T0));
    await ws.tx(actor(), T0, async (t) => { await t.insert("grant", "G-1", { userId: "u1" }); return t.list("grant"); });
    expect(lines(warn)).toEqual([]);
  });
});
