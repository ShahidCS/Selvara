import { describe, expect, it } from "vitest";
import { afterSave, isBehind, isOver, ownText, typeIn, type Typed } from "@/lib/typedField";

/* A page in small: one field of one record, as hooks/useRecordField.ts keeps it. */
function field(id: string, value: string, version = 1) {
  const rec = { id, value, version }; let typed: Typed<string> | null = null;
  const settle = () => { if (isOver(typed, rec.id, rec.value)) typed = null; };
  const own = () => { settle(); return ownText(typed, rec.id, rec.value); };
  return {
    type: (v: string) => { typed = typeIn(own(), rec.id, v, rec.value, rec.version); settle(); },
    /** The person presses Save: the returned function is called when the answer is there. */
    press: () => { const sent = typed, at = { ...rec }; return (...stored: [] | [string]) => { typed = afterSave(typed, sent, at.id, at.value, ...stored); settle(); }; },
    record: (x: Partial<typeof rec>) => { Object.assign(rec, x); settle(); },
    shows: () => own()?.v ?? rec.value,
    /** The version the next save is held to, or null: the newest one. */
    held: () => (isBehind(own(), rec.value) ? own()!.version : null),
  };
}

describe("a field of a record while a save is running", () => {
  it("follows the record when nothing was typed since, also when the server trimmed the text", () => {
    const f = field("ISS-1", ""); f.type("  No owner "); const saved = f.press(); f.record({ value: "No owner", version: 2 }); saved();
    expect(f.shows()).toBe("No owner"); f.record({ value: "Changed later", version: 3 }); expect(f.shows()).toBe("Changed later");
  });
  it("keeps what was typed since, and the next save is not refused", () => {
    const f = field("ISS-1", ""); f.type(" No owner"); const saved = f.press(); f.type("Switched off"); f.record({ value: "No owner", version: 2 }); saved();
    expect([f.shows(), f.held()]).toEqual(["Switched off", null]);
    const again = f.press(); f.type("Switched off in May"); f.record({ value: "Switched off", version: 3 }); again(); expect([f.shows(), f.held()]).toEqual(["Switched off in May", null]);
  });
  it("keeps the text that was there before, when it was put back or emptied meanwhile", () => {
    for (const before of ["The first text", ""]) {
      const f = field("ISS-1", before); f.type("Another text"); const saved = f.press(); f.type(before); f.record({ value: "Another text", version: 2 }); saved();
      expect([f.shows(), f.held()]).toEqual([before, null]);
    }
  });
  it("follows the record after text was put back without a save, or when the save was refused", () => {
    const f = field("ISS-1", "First"); f.type("Second"); f.type("First"); f.record({ value: "Third", version: 2 }); expect([f.shows(), f.held()]).toEqual(["Third", null]);
    f.type("Fourth"); f.press(); f.type("Third"); f.record({ value: "Fifth", version: 3 }); expect(f.shows()).toBe("Fifth");
  });
  it("is held to its own version when somebody else changed the value meanwhile", () => {
    const f = field("ISS-1", ""); f.type("Mine"); const saved = f.press(); f.type("Mine, longer"); f.record({ value: "Theirs", version: 3 }); saved();
    expect([f.shows(), f.held()]).toEqual(["Mine, longer", 1]);
  });
  it("starts from what was stored when the change stored another value than the field held", () => {
    const f = field("AUD-1", "2026-10-01"); const stopped = f.press(); f.type("2026-11-01"); f.record({ value: "", version: 2 }); stopped("");
    expect([f.shows(), f.held()]).toEqual(["2026-11-01", null]);
    const g = field("AUD-1", "2026-10-01"); g.type("2026-11-01"); const end = g.press(); g.record({ value: "", version: 2 }); end(""); expect(g.shows()).toBe("");
  });
  it("leaves what is typed in another record opened meanwhile, also when the text is the same", () => {
    const f = field("ISS-1", ""); f.type("Expired password"); const saved = f.press(); f.record({ id: "ISS-2", value: "", version: 7 }); f.type("Expired password"); saved();
    expect([f.shows(), f.held()]).toEqual(["Expired password", null]);
  });
  it("compares a group of fields without the spaces around each", () => {
    type Set = Record<string, string>; const stored: Set = { domain: "example.test", client: "abc" };
    const t = afterSave<Set>({ id: "C1", v: { domain: "other.test", client: "abc" }, from: { domain: "", client: "" }, version: 1 }, { id: "C1", v: { domain: " example.test ", client: "abc" }, from: { domain: "", client: "" }, version: 1 }, "C1", { domain: "", client: "" });
    expect(isBehind(t, stored)).toBe(false); expect(isBehind(t, { ...stored, client: "xyz" })).toBe(true);
  });
});
