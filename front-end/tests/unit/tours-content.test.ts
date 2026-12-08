import { describe, expect, it } from "vitest";
import nav from "@/data/nav.json";
import roles from "@/data/roles.json";
import { MODULE_TOURS, STRAY_VARIANTS, TOUR_AUDIENCES, audienceOf, tourFor, type TourStep } from "@/data/tours";
import { TOUR_KEY } from "@/lib/tours";

/* Every module in the sidebar has a guided tour, and every tour is short, plain and well formed. */
/** No DOM in unit tests: a structural check (allowed characters, balanced brackets, parentheses and quotes). The e2e tour test runs real ones. */
const selectorLooksValid = (sel: string) => {
  if (!/^[\w#.[\]="':\-() >,*^$|~+]+$/.test(sel)) return false;
  const count = (c: string) => sel.split(c).length - 1;
  return count("[") === count("]") && count("(") === count(")") && count('"') % 2 === 0;
};
const MODS = (["ws", "admin"] as const).flatMap((sp) => (nav.NAV[sp] as { items: string[][] }[]).flatMap((g) => g.items.map((i) => i[0])));
describe("guided tours", () => {
  it("give variants only for modules that have a tour", () => {
    expect(STRAY_VARIANTS).toEqual([]);
  });
  it("give a role group a variant only for a module one of its roles opens", () => {
    const RM = (roles as unknown as { ROLE_MODS: Record<string, Record<string, string[] | "*">> }).ROLE_MODS;
    const opens = (role: string, mod: string) => Object.values(RM[role] ?? {}).some((m) => m === "*" || m.includes(mod));
    const PERSONAL = new Set(["auth", "help"]); // every signed-in person
    const bad = Object.entries(MODULE_TOURS).flatMap(([mod, t]) => Object.keys(t.variants ?? {}).filter((aud) =>
      !PERSONAL.has(mod) && !Object.keys(RM).some((r) => audienceOf(r) === aud && opens(r, mod))).map((aud) => `${mod}.${aud}`));
    expect(bad).toEqual([]);
  });
  it("limit a step to roles that get that tour, and leave each role at least 3 steps", () => {
    const RM = (roles as unknown as { ROLE_MODS: Record<string, unknown> }).ROLE_MODS;
    const bases = [...new Set(Object.keys(RM).map((r) => r.replace(/\d+$/, "")))];
    const bad: string[] = [];
    for (const [mod, t] of Object.entries(MODULE_TOURS)) {
      const sets: [string, TourStep[]][] = [["", t.steps], ...Object.entries(t.variants ?? {}).map(([aud, v]) => [aud, v!.steps] as [string, TourStep[]])];
      for (const [aud, steps] of sets) for (const st of steps) for (const r of st.roles ?? []) {
        if (!bases.includes(r) || (aud && audienceOf(r) !== aud)) bad.push(`${mod}.${aud || "general"}: ${r}`);
      }
      for (const [aud, steps] of sets) if (steps.some((st) => st.roles)) for (const r of bases.filter((b) => !aud || audienceOf(b) === aud)) {
        if (steps.filter((st) => !st.roles || st.roles.includes(r)).length < 3) bad.push(`${mod}.${aud || "general"} leaves ${r} under 3 steps`);
      }
    }
    expect(bad).toEqual([]);
  });
  it("cover every module in the sidebar", () => {
    expect(MODS.filter((m) => !MODULE_TOURS[m])).toEqual([]);
  });
  const wellFormed = (version: number, steps: TourStep[]) => {
    expect(Number.isInteger(version) && version >= 1).toBe(true);
    expect(steps.length).toBeGreaterThanOrEqual(3); expect(steps.length).toBeLessThanOrEqual(12);
    for (const s of steps) {
      expect(s.title.length).toBeGreaterThan(0); expect(s.title.length).toBeLessThanOrEqual(60);
      expect(s.body.length).toBeGreaterThan(0); expect(s.body.length).toBeLessThanOrEqual(260);
      if (s.target) expect(selectorLooksValid(s.target), s.target).toBe(true);
    }
  };
  it.each(Object.entries(MODULE_TOURS))("%s: 3 to 12 steps, short text, valid selectors", (mod, t) => {
    expect(TOUR_KEY.test(mod), mod).toBe(true);
    wellFormed(t.version, t.steps);
    for (const [aud, v] of Object.entries(t.variants ?? {})) {
      expect(TOUR_AUDIENCES, `${mod}.${aud}`).toContain(aud);
      expect(TOUR_KEY.test(`${mod}.${aud}`)).toBe(true);
      wellFormed(v!.version, v!.steps);
      if (v!.title) expect(v!.title.length).toBeLessThanOrEqual(60);
    }
  });
});

describe("tour for a role", () => {
  it("maps each role, numbered demo ids included, to its audience", () => {
    expect(audienceOf("admin")).toBe("manage"); expect(audienceOf("owner")).toBe("manage"); expect(audienceOf("admin2")).toBe("manage");
    expect(audienceOf("analyst")).toBe("contribute"); expect(audienceOf("employee")).toBe("contribute");
    expect(audienceOf("viewer")).toBe("readonly"); expect(audienceOf("auditor")).toBe("readonly");
    expect(audienceOf("vendor")).toBe("vendor"); expect(audienceOf("billing")).toBe("billing");
    expect(audienceOf("super2")).toBe("super"); expect(audienceOf("support")).toBe("support");
    expect(audienceOf("stranger")).toBeNull(); expect(audienceOf("")).toBeNull(); expect(audienceOf("constructor")).toBeNull(); expect(audienceOf(null)).toBeNull();
  });
  it("gives the module's general tour, under the module key, when the role has no variant", () => {
    const t = tourFor("overview", "stranger")!;
    expect(t.key).toBe("overview"); expect(t.steps).toBe(MODULE_TOURS.overview.steps); expect(t.version).toBe(MODULE_TOURS.overview.version);
    for (const [mod, m] of Object.entries(MODULE_TOURS)) for (const aud of TOUR_AUDIENCES) {
      const role = { manage: "admin", contribute: "analyst", readonly: "viewer", vendor: "vendor", billing: "billing", super: "super", support: "support" }[aud];
      const r = tourFor(mod, role)!; const v = m.variants?.[aud];
      expect(r.key).toBe(v ? `${mod}.${aud}` : mod);
      const all = v ? v.steps : m.steps;
      expect(r.steps).toEqual(all.filter((st) => !st.roles || st.roles.includes(role))); // a step for one role of the group only
      expect(r.version).toBe(v ? v.version : m.version);
    }
  });
  it("has nothing for an unknown module or an inherited property name", () => {
    expect(tourFor("nope", "admin")).toBeNull();
    expect(tourFor("constructor", "admin")).toBeNull();
    expect(tourFor("__proto__", "admin")).toBeNull();
  });
  it("shows a step written for one role of a group to that role only", () => {
    const titles = (role: string) => tourFor("work", role)!.steps.map((s) => s.title);
    expect(titles("employee")).toContain("Records you own elsewhere"); expect(titles("employee")).not.toContain("Records you own");
    expect(titles("analyst")).toContain("Records you own"); expect(titles("analyst")).not.toContain("Records you own elsewhere");
    expect(tourFor("work", "analyst")!.key).toBe("work.contribute"); // still the group's tour, seen once per group
  });
  it("accepts module and variant keys only", () => {
    for (const k of ["risk", "vendors.manage", "auditlog.readonly"]) expect(TOUR_KEY.test(k), k).toBe(true);
    for (const k of ["vendors.", ".manage", "Vendors.Manage", "a", "../x", "risk.manage.x", "risk manage"]) expect(TOUR_KEY.test(k), k).toBe(false);
  });
});
