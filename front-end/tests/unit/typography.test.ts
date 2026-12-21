import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/* SEL-TYP-001 (docs/architecture/TYPOGRAPHY.md): conformance checks for the typography standard.
   1. typography.css is generated from typography.tokens.json and is up to date;
   2. the font files and their licence match the SHA-256 hashes in the token file (supply chain);
   3. no font is loaded from a third party, and every @font-face is self-hosted;
   4. font sizes and weights come from the scale. Values that predate the standard are a ratchet: their counts may fall, never rise. */
const FE = path.resolve(__dirname, "../..");
const SRC = path.join(FE, "src");
const tokens = JSON.parse(fs.readFileSync(path.join(SRC, "styles/typography.tokens.json"), "utf8")) as {
  fonts: Record<string, { family: string; stack: string; file: string; sha256: string; licenceFile: string; licenceSha256: string }>;
  weights: number[];
  minimumSizeRem: number;
  roles: Record<string, { size: string; weight: number; emphasis?: number }>;
};
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const rel = (f: string) => path.relative(SRC, f).split(path.sep).join("/");
const files = walk(SRC);
const css = files.filter((f) => f.endsWith(".css"));
const code = files.filter((f) => /\.(tsx?|jsx?)$/.test(f));
const sha = (p: string) => createHash("sha256").update(fs.readFileSync(path.join(FE, p))).digest("hex");
const norm = (v: string) => v.trim().replace(/^["'`]|["'`]$/g, "").replace(/^0\./, ".");

/* Font sizes outside the scale that are still allowed. The 125 legacy uses were moved to roles after the visual review (Design System Owner
   sign-off, 20 December 2026). What remains is a recorded deviation (DESIGN_SYSTEM.md): the one-time-code inputs keep 18px so the six digits
   read clearly. A count may fall, never rise. */
const LEGACY_SIZES: Record<string, number> = {
  "1.125rem": 3, // 18px: one-time-code inputs in features/auth/AuthPanels.tsx (deviation)
};
const LEGACY_WEIGHTS: Record<string, number> = { "700": 0 };

/* Values that are not literal sizes but are allowed: relative sizes, inheritance, tokens, and the avatar initials (sized from the avatar, in px). */
const isRelative = (v: string) => /^[0-9.]+em$/.test(v) || v === "inherit" || /^var\(--(type-[a-z0-9-]+-size|fs-help)\)$/.test(v);
const SPECIAL = new Set(["calc(var(--s,28px) * .38)", "clamp(1.5rem,calc((100cqi - (var(--cols) - 1) * var(--kgap)) / var(--cols) / 6),2.25rem)"]);

function sizesInUse() {
  const out: { where: string; value: string }[] = [];
  for (const f of css) fs.readFileSync(f, "utf8").split("\n").forEach((l, i) => { for (const m of l.matchAll(/font-size\s*:\s*([^;}]+)/g)) out.push({ where: `${rel(f)}:${i + 1}`, value: norm(m[1]) }); });
  for (const f of code) fs.readFileSync(f, "utf8").split("\n").forEach((l, i) => {
    for (const m of l.matchAll(/fontSize\s*:\s*([^,}]+)/g)) for (const q of m[1].matchAll(/["'`]([^"'`]+)["'`]/g)) out.push({ where: `${rel(f)}:${i + 1}`, value: norm(q[1]) });
  });
  return out;
}

describe("SEL-TYP-001 typography standard", () => {
  it("typography.css is generated from the token file and up to date", () => {
    expect(() => execFileSync("node", ["scripts/generate-typography.mjs", "--check"], { cwd: FE, stdio: "pipe" })).not.toThrow();
  });

  it("every role uses an allowed weight, and no role is smaller than the minimum size", () => {
    for (const [name, r] of Object.entries(tokens.roles)) {
      expect(tokens.weights, name).toContain(r.weight);
      if (r.emphasis !== undefined) expect(tokens.weights, `${name} emphasis`).toContain(r.emphasis);
      for (const m of r.size.matchAll(/([0-9.]+)rem/g)) expect(Number(m[1]), name).toBeGreaterThanOrEqual(tokens.minimumSizeRem);
      expect(r.size, `${name} must be rem`).not.toMatch(/px/);
    }
  });

  it("font files and their licence match the recorded SHA-256 hashes", () => {
    for (const [k, f] of Object.entries(tokens.fonts)) {
      expect(sha(f.file), `${k} ${f.file}`).toBe(f.sha256);
      expect(sha(f.licenceFile), `${k} ${f.licenceFile}`).toBe(f.licenceSha256);
    }
  });

  it("the font stacks in portal.css match the token file", () => {
    const portal = fs.readFileSync(path.join(SRC, "styles/portal.css"), "utf8");
    expect(portal).toContain(`--font: ${tokens.fonts.sans.stack};`);
    expect(portal).toContain(`--font-mono: ${tokens.fonts.mono.stack};`);
  });

  it("fonts are self-hosted: no third-party font host, every @font-face points at /fonts/", () => {
    const HOSTS = /fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net|p\.typekit\.net|fonts\.bunny\.net|fast\.fonts\.net|cdn\.jsdelivr\.net\/npm\/@fontsource|fontshare\.com/;
    const scanned = [...files.filter((f) => /\.(css|tsx?|jsx?|html|json)$/.test(f)), path.join(FE, "next.config.js"), path.join(FE, "vercel.json")];
    const found = scanned.filter((f) => HOSTS.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(found).toEqual([]);
    for (const f of css) for (const m of fs.readFileSync(f, "utf8").matchAll(/@font-face\s*\{[^}]*\}/g)) {
      for (const u of m[0].matchAll(/url\(\s*["']?([^"')]+)/g)) expect(u[1], rel(f)).toMatch(/^\/fonts\/[A-Za-z0-9-]+\.woff2$/);
    }
    expect(fs.readFileSync(path.join(FE, "next.config.js"), "utf8")).toMatch(/"font-src 'self'"/); // no data: (SEL-TYP-001 open item 5, closed)
  });

  it("font sizes come from the scale; legacy values may only decrease", () => {
    const scale = new Set(Object.values(tokens.roles).map((r) => norm(r.size)));
    const legacy: Record<string, number> = {};
    const offScale: string[] = [];
    for (const { where, value } of sizesInUse()) {
      if (scale.has(value) || isRelative(value) || SPECIAL.has(value)) continue;
      if (value in LEGACY_SIZES) { legacy[value] = (legacy[value] ?? 0) + 1; continue; }
      offScale.push(`${where} ${value}`);
    }
    expect(offScale, "use a type role (docs/architecture/TYPOGRAPHY.md) instead of a new size").toEqual([]);
    for (const [v, max] of Object.entries(LEGACY_SIZES)) expect(legacy[v] ?? 0, `legacy ${v}: lower LEGACY_SIZES when you migrate`).toBeLessThanOrEqual(max);
  });

  it("font weights are 300 to 600; legacy 700 may only decrease", () => {
    const allowed = new Set(tokens.weights.map(String));
    const bad: string[] = [];
    let w700 = 0;
    const check = (where: string, raw: string) => {
      for (const v of raw.match(/\b[1-9]00\b|\bbold(er)?\b/g) ?? []) {
        if (allowed.has(v)) continue;
        if (v === "700") { w700++; continue; }
        bad.push(`${where} ${v}`);
      }
    };
    for (const f of css) {
      const text = fs.readFileSync(f, "utf8").replace(/@font-face\s*\{[^}]*\}/g, "");
      text.split("\n").forEach((l, i) => { for (const m of l.matchAll(/font-weight\s*:\s*([^;}]+)/g)) check(`${rel(f)}:${i + 1}`, m[1]); });
    }
    for (const f of code) fs.readFileSync(f, "utf8").split("\n").forEach((l, i) => { for (const m of l.matchAll(/fontWeight\s*:\s*([^,}]+)/g)) check(`${rel(f)}:${i + 1}`, m[1]); });
    expect(bad).toEqual([]);
    expect(w700).toBeLessThanOrEqual(LEGACY_WEIGHTS["700"]);
  });

  it("bold and headings use 600, never the browser's 700", () => {
    const portal = fs.readFileSync(path.join(SRC, "styles/portal.css"), "utf8");
    expect(portal).toMatch(/b,strong\{font-weight:600\}/);
    expect(portal).toMatch(/h1,h2,h3,h4,h5,h6\{font-weight:600\}/);
  });

  it("italic text has a real italic face (no synthesized italic)", () => {
    const portal = fs.readFileSync(path.join(SRC, "styles/portal.css"), "utf8");
    const italicFaces = [...portal.matchAll(/@font-face\s*\{[^}]*font-style:italic[^}]*\}/g)].map((m) => m[0]);
    expect(italicFaces.some((f) => f.includes('font-family:"Geist"') && f.includes(`/${tokens.fonts.sansItalic.file.replace("public/", "")}`))).toBe(true);
  });

  it("no font-size clamp() or calc() has a px end point (it would not follow the browser's text size)", () => {
    const found: string[] = [];
    for (const { where, value } of sizesInUse()) if (/^(clamp|min|max)\(/.test(value) && /\d px|\dpx/.test(value) && !SPECIAL.has(value)) found.push(`${where} ${value}`);
    expect(found).toEqual([]);
  });
});
