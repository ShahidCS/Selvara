/* The PII blocker's names (lib/pii.ts). Owner decision (2026-12-03): keep a cap, raise it with a faster matcher. The matcher must find exactly
   what the single pattern it replaces found (same places, same order, same winner), for any number of names up to the cap, and refuse more. */
import { describe, expect, it } from "vitest";
import { NAMES_MAX, NamesMatcher, TooManyNames, findPii, maskPii, nameKey } from "@/lib/pii";

/** The single pattern before this change (lib/pii.ts at 0.4.14), without its 2,000 cap: the reference the matcher must agree with. */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function oldPattern(names: string[]): RegExp | null {
  const list = [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= 5 && /\s/.test(n)))].sort((a, b) => b.length - a.length);
  return list.length ? new RegExp(`(?<![\\p{L}])(?:${list.map((n) => esc(n).replace(/\s+/g, "\\s+")).join("|")})(?![\\p{L}])`, "giu") : null;
}
const oldSpans = (names: string[], text: string) => { const re = oldPattern(names); return re ? [...text.matchAll(re)].map((m) => [m.index!, m.index! + m[0].length]) : []; };

/** A small seeded generator, so a failure can be replayed. */
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pick = <T,>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];

describe("the names index's case key", () => {
  it("is the same for every two characters the case-insensitive Unicode mode treats as equal (every cased character, this engine)", () => {
    const cased = /[\p{Changes_When_Casemapped}\p{Changes_When_Casefolded}\p{Cased}]/u; const set: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) { if (cp >= 0xd800 && cp <= 0xdfff) continue; const c = String.fromCodePoint(cp); if (cased.test(c)) set.push(c); }
    const joined = set.join("\u0000"); const bad: string[] = []; let pairs = 0;
    for (const a of set) for (const m of joined.matchAll(new RegExp(esc(a), "giu"))) {
      if (m[0] === a) continue; pairs++;
      if (nameKey(a) !== nameKey(m[0])) bad.push(`U+${a.codePointAt(0)!.toString(16)} ~ U+${m[0].codePointAt(0)!.toString(16)}`);
    }
    expect(pairs).toBeGreaterThan(2000); // the check really compared characters
    expect(bad).toEqual([]);
  });
  it("leaves every other character as it is", () => {
    const cased = /[\p{Changes_When_Casemapped}\p{Changes_When_Casefolded}\p{Cased}]/u; const moved: number[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) { if (cp >= 0xd800 && cp <= 0xdfff) continue; const c = String.fromCodePoint(cp); if (!cased.test(c) && nameKey(c) !== c) moved.push(cp); }
    expect(moved).toEqual([]);
  });
});

describe("the names matcher finds what the single pattern found", () => {
  const pieces = ["an", "Bel", "s", "S", "ſ", "k", "K", "K", "σ", "ς", "Σ", "İ", "i", "ı", "I", "ß", "ẞ", "ΐ", "ΐ",
    "ﬅ", "ﬆ", "é", "é", "\u{10400}", "\u{10428}", "'", "-", ".", "(", ")", "*", "+", "?", "1", "ͅ", "ι", "Ω", "ω", "jor", "dan"];
  const spaces = [" ", "  ", "\t", " ", "\n", "　"];
  const between = [" ", "x", "1", "-", " ", "\n", "é", "\u{1f600}", ".", "'s ", "(", "ͅ", "", "\u{10428}"];
  /** One character as another the regex treats as equal, where there is one. */
  const variants: Record<string, string[]> = { s: ["S", "ſ"], k: ["K", "K"], "σ": ["ς", "Σ"], "ß": ["ẞ"], "ΐ": ["ΐ"], "ﬅ": ["ﬆ"], "ι": ["ͅ", "Ι"], "ω": ["Ω", "Ω"], "\u{10400}": ["\u{10428}"] };
  const vary = (r: () => number, s: string) => [...s].map((c) => { const lo = c.toLowerCase(); const v = variants[c] ?? variants[lo]; const x = r();
    return v && x < 0.5 ? pick(r, v) : x < 0.7 && [...c.toUpperCase()].length === 1 ? c.toUpperCase() : x < 0.85 && [...lo].length === 1 ? lo : c; }).join("");
  const word = (r: () => number) => Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(r, pieces)).join("");
  const name = (r: () => number) => Array.from({ length: 2 + Math.floor(r() * 2) }, () => word(r)).join(pick(r, spaces));

  it("at the same places, in the same order, with the same winner (3,000 random cases with tricky letters, spaces and prefixes)", () => {
    let total = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const r = rng(seed); const names = Array.from({ length: 1 + Math.floor(r() * 12) }, () => name(r));
      // a name that starts with another one, so the longer one has to win
      if (r() < 0.3 && names[0]) names.push(`${names[0]} ${word(r)}`);
      let text = ""; for (let i = 0; i < 8; i++) text += pick(r, between) + (r() < 0.6 ? vary(r, pick(r, names).replace(/\s+/g, () => pick(r, spaces))) : word(r));
      const want = oldSpans(names, text); const got = new NamesMatcher(names).spans(text); total += want.length;
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`seed ${seed}: ${JSON.stringify({ names, text, want, got })}`);
    }
    expect(total).toBeGreaterThan(3000); // the cases really contain names to find
  }, 60_000);
  it("over realistic names: whole words, any case, any whitespace between words, the longest name first", () => {
    const people = ["Jordan Avery", "Jordan Avery-Smith", "Casey Lin", "Ana Li", "Sam", "Riley", "  Morgan   Blake  ", "O'Neil Hart", "Zoë Ångström"];
    const text = "Ask Jordan Avery-Smith and JORDAN\tAVERY, not XJordan Avery or Jordan Averyx; (Casey Lin) and morgan blake and o'neil hart, zoË ÅNGSTRÖM. Sam and Riley stay.";
    expect(new NamesMatcher(people).spans(text)).toEqual(oldSpans(people, text));
    expect(maskPii(text, people)).toBe("Ask [PERSON] and [PERSON], not XJordan Avery or Jordan Averyx; ([PERSON]) and [PERSON] and [PERSON], [PERSON]. Sam and Riley stay.");
    expect(findPii([{ where: "the request", text }], people)).toEqual([{ kind: "person's name", where: "the request", count: 6 }]);
  });
});

describe("the names matcher's limit", () => {
  const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `Person ${String(from + i).padStart(6, "0")} Example`);

  it("checks every name up to the limit: a short name past the old 2,000 is found", () => {
    const names = [...many(2500), "Ana Li"]; // the shortest: the old pattern held only the 2,000 longest, so it was never checked
    expect(maskPii("Draft a note to Ana Li", names)).toBe("Draft a note to [PERSON]");
    expect(findPii([{ where: "your question", text: "Draft a note to ana li" }], names)).toEqual([{ kind: "person's name", where: "your question", count: 1 }]);
  });
  it("holds NAMES_MAX names and refuses one more rather than leave a name unchecked", () => {
    expect(new NamesMatcher(many(NAMES_MAX)).size).toBe(NAMES_MAX);
    expect(() => new NamesMatcher(many(NAMES_MAX + 1))).toThrow(TooManyNames);
    expect(() => maskPii("anything", many(NAMES_MAX + 1))).toThrow(TooManyNames);
    // duplicates and names it skips (one word, under 5 characters) do not count
    expect(new NamesMatcher([...many(NAMES_MAX), ...many(10), "Sam", "Al B"]).size).toBe(NAMES_MAX);
  });
  it("is fast at the limit: built once, then each value checked in a few milliseconds (timings logged; the bound is generous)", () => {
    const names = many(NAMES_MAX); const text = ("Draft a reminder about the quarterly access review for Person 049999 Example and the operations team. ").repeat(19);
    let t = performance.now(); const m = new NamesMatcher(names); const build = performance.now() - t;
    t = performance.now(); let found = 0; for (let i = 0; i < 100; i++) found += m.spans(text).length; const scan = (performance.now() - t) / 100;
    t = performance.now(); const big = m.spans("1-".repeat(50_000) + " Person 000001 Example"); const worst = performance.now() - t;
    // every name shares its first word, and the text repeats it: each place is looked up whole, never tried against all 50,000
    t = performance.now(); const same = m.spans("Person ".repeat(14_000) + "Person 000002 Example"); const shared = performance.now() - t;
    console.info(`names matcher: ${NAMES_MAX} names built in ${build.toFixed(0)} ms; ${text.length} characters checked in ${scan.toFixed(2)} ms; 100,000 characters without a space in ${worst.toFixed(0)} ms; the shared first word 14,000 times in ${shared.toFixed(0)} ms`);
    expect(found).toBe(100 * 19); expect(big).toHaveLength(1); expect(same).toHaveLength(1);
    expect(build + scan * 100 + worst + shared).toBeLessThan(10_000); // before: 2,000 names took about 70 ms for each of these values
  });
});
