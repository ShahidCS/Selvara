import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/* SEL-TYP-001 (docs/architecture/TYPOGRAPHY.md): conformance checks for the typography standard.
   1. typography.css is generated from typography.tokens.json and is up to date;
   2. the font files and their licence match the SHA-256 hashes in the token file (supply chain);
   3. no font is loaded from a third party, and every @font-face is self-hosted;
   4. font sizes are role tokens, never literals, and weights come from the scale;
   5. a role is four values: line height, letter spacing and the weight set beside a size are checked against the role too. Values that
      predate that check are ratchets: their counts may fall, never rise. */
const FE = path.resolve(__dirname, "../..");
const SRC = path.join(FE, "src");
const tokens = JSON.parse(fs.readFileSync(path.join(SRC, "styles/typography.tokens.json"), "utf8")) as {
  fonts: Record<string, { family: string; stack: string; file: string; sha256: string; licenceFile: string; licenceSha256: string }>;
  weights: number[];
  minimumSizeRem: number;
  roles: Record<string, { size: string; lineHeight: string; weight: number; tracking: string; emphasis?: number }>;
  leading: Record<string, string>;
  tracking: Record<string, string>;
};
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const rel = (f: string) => path.relative(SRC, f).split(path.sep).join("/");
const files = walk(SRC);
const css = files.filter((f) => f.endsWith(".css"));
const code = files.filter((f) => /\.(tsx?|jsx?)$/.test(f));
const sha = (p: string) => createHash("sha256").update(fs.readFileSync(path.join(FE, p))).digest("hex");
const norm = (v: string) => v.trim().replace(/^["'`]|["'`]$/g, "").replace(/^(-?)0\./, "$1.");

/* Font sizes outside the scale. None is left: the one-time-code inputs, the last recorded deviation (18px), use the code-entry role
   since version 2.0.0. The map stays so that a future deviation is recorded with its count. */
const LEGACY_SIZES: Record<string, number> = {};
const LEGACY_WEIGHTS: Record<string, number> = { "700": 0 };

/* A size is a role token. Also allowed: sizes relative to the surrounding text, inheritance, the help-text alias of body-sm, and two computed
   sizes (the avatar initials, sized from the avatar in px, and the fluid KPI strip value). A literal rem value is refused even when it equals
   a scale value: it would not follow a change to typography.tokens.json. */
const isToken = (v: string) => /^var\(--(type-[a-z0-9-]+-size|fs-help)\)$/.test(v);
const isRelative = (v: string) => /^[0-9.]+em$/.test(v) || v === "inherit";
const SPECIAL = new Set(["calc(var(--s,28px) * .38)", "clamp(1.5rem,calc((100cqi - (var(--cols) - 1) * var(--kgap)) / var(--cols) / 6),2.25rem)"]);

/* A line height or letter spacing is a role's (--type-<role>-lh, --type-<role>-track) or one of the named values in the token file's
   "leading" and "tracking" blocks (--type-leading-<name>, --type-tracking-<name>), each kept for one stated purpose. No literal is left
   (SEL-TYP-001 2.2.0), so these stay empty: a new literal fails. */
const LEGACY_LINE_HEIGHTS: Record<string, number> = {};
const LEGACY_TRACKING: Record<string, number> = {};
const namedTokens = (group: "leading" | "tracking") => new Set(Object.keys(tokens[group]).filter((n) => !n.startsWith("$")).map((n) => `var(--type-${group}-${n})`));
/* A weight set beside a role's size that is neither the role's weight nor its emphasized weight, as "<role>@<weight>". None is left. */
const LEGACY_PAIRINGS: Record<string, number> = {};

const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "");
/* The style object (or CSS block) around position i: from its opening brace to the matching closing brace. */
function enclosing(t: string, i: number) {
  let d = 0, s = i, e = i;
  for (; s >= 0; s--) { if (t[s] === "}") d++; else if (t[s] === "{") { if (d === 0) break; d--; } }
  for (d = 0; e < t.length; e++) { if (t[e] === "{") d++; else if (t[e] === "}") { if (d === 0) break; d--; } }
  return t.slice(Math.max(s, 0), e + 1);
}
/* Every CSS declaration of `prop` outside typography.css and @font-face, and every quoted value of the React style key `key`. */
function valuesOf(prop: string, key: string) {
  const out: string[] = [];
  for (const f of css.filter((f) => !f.endsWith("typography.css"))) for (const m of strip(fs.readFileSync(f, "utf8")).replace(/@font-face\s*\{[^}]*\}/g, "").matchAll(new RegExp(`(?<![a-z-])${prop}\\s*:\\s*([^;}]+)`, "g"))) out.push(norm(m[1]));
  for (const f of code) for (const m of fs.readFileSync(f, "utf8").matchAll(new RegExp(`\\b${key}\\s*:\\s*([^,}]+)`, "g"))) {
    const quoted = [...m[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((q) => norm(q[1]));
    out.push(...(quoted.length ? quoted : [norm(m[1])]));
  }
  return out;
}
const tally = (vs: string[]) => vs.reduce<Record<string, number>>((a, v) => { a[v] = (a[v] ?? 0) + 1; return a; }, {});
/* A ratchet: no value outside the list, and no count above the recorded one. */
function expectRatchet(actual: Record<string, number>, legacy: Record<string, number>, hint: string) {
  expect(Object.keys(actual).filter((k) => !(k in legacy)), hint).toEqual([]);
  for (const [k, max] of Object.entries(legacy)) expect(actual[k] ?? 0, `${k}: lower the recorded count when you migrate`).toBeLessThanOrEqual(max);
}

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

  it("the fallback faces match the token file, name only fonts on the device, and sit second in the stack", () => {
    const fb = JSON.parse(fs.readFileSync(path.join(SRC, "styles/typography.tokens.json"), "utf8")).fallbacks as Record<string, { family: string; style: string; weight: string; local: string[]; sizeAdjust: string; ascentOverride: string; descentOverride: string; lineGapOverride: string } | string>;
    const portal = fs.readFileSync(path.join(SRC, "styles/portal.css"), "utf8");
    const faces = [...portal.matchAll(/@font-face\s*\{[^}]*\}/g)].map((m) => m[0]).filter((f) => f.includes('font-family:"Geist Fallback"'));
    const want = Object.entries(fb).filter(([k]) => !k.startsWith("$")).map(([, f]) => { const x = f as Exclude<typeof f, string>; return `@font-face{font-family:"${x.family}";src:${x.local.map((n) => `local("${n}")`).join(",")};font-weight:${x.weight};font-style:${x.style};size-adjust:${x.sizeAdjust};ascent-override:${x.ascentOverride};descent-override:${x.descentOverride};line-gap-override:${x.lineGapOverride}}`; });
    expect(faces).toEqual(want);
    for (const f of faces) expect(f, "a fallback face never downloads a font").not.toMatch(/url\(/);
    expect(tokens.fonts.sans.stack).toMatch(/^"Geist", "Geist Fallback", /);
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

  it("font sizes are role tokens, never literal values; the recorded deviation may only decrease", () => {
    const legacy: Record<string, number> = {};
    const literal: string[] = [];
    for (const { where, value } of sizesInUse()) {
      if (isToken(value) || isRelative(value) || SPECIAL.has(value)) continue;
      if (value in LEGACY_SIZES) { legacy[value] = (legacy[value] ?? 0) + 1; continue; }
      literal.push(`${where} ${value}`);
    }
    expect(literal, "use a type role: var(--type-<role>-size) or a .t-<role> class (docs/architecture/TYPOGRAPHY.md)").toEqual([]);
    for (const [v, max] of Object.entries(LEGACY_SIZES)) expect(legacy[v] ?? 0, `legacy ${v}: lower LEGACY_SIZES when you migrate`).toBeLessThanOrEqual(max);
    for (const { value } of sizesInUse()) for (const m of value.matchAll(/--type-([a-z0-9-]+)-size/g)) expect(Object.keys(tokens.roles), value).toContain(m[1]);
    const portal = fs.readFileSync(path.join(SRC, "styles/portal.css"), "utf8");
    expect(portal, "links in running text are underlined").toMatch(/a:not\(\[class\]\)\{text-decoration:underline/);
    expect(portal, "input text is 16px on touch devices").toMatch(/@media \(pointer:coarse\)\{\.input,\.select,textarea\.input\{font-size:var\(--type-input-touch-size\)\}\}/);
    expect(portal).toMatch(/--fs-help:var\(--type-body-sm-size\)/);
    expect(portal).toMatch(/body\{[^}]*font-size:var\(--type-body-md-size\)/);
  });

  it("line heights are a role's; values that predate the check may only decrease", () => {
    const other = valuesOf("line-height", "lineHeight").filter((v) => !/^var\(--type-[a-z0-9-]+-lh\)$/.test(v) && !namedTokens("leading").has(v) && v !== "inherit");
    expectRatchet(tally(other), LEGACY_LINE_HEIGHTS, "use the role's line height: var(--type-<role>-lh) or a .t-<role> class");
  });

  it("letter spacing is a role's; values that predate the check may only decrease, and none is new in px", () => {
    const other = valuesOf("letter-spacing", "letterSpacing").filter((v) => !/^var\(--type-[a-z0-9-]+-track\)$/.test(v) && !namedTokens("tracking").has(v) && v !== "inherit" && v !== "normal");
    expectRatchet(tally(other), LEGACY_TRACKING, "use the role's tracking: var(--type-<role>-track) or a .t-<role> class");
  });

  it("the named line heights and letter spacings are ratios and em, never px or rem, and each is in use", () => {
    const used = [...css, ...code].filter((f) => !f.endsWith("typography.css")).map((f) => fs.readFileSync(f, "utf8")).join("\n");
    for (const [n, v] of Object.entries(tokens.leading)) if (!n.startsWith("$")) { expect(v, `leading.${n}`).toMatch(/^[0-9.]+$/); expect(used, `leading.${n} is unused: remove it`).toContain(`var(--type-leading-${n})`); }
    for (const [n, v] of Object.entries(tokens.tracking)) if (!n.startsWith("$")) { expect(v, `tracking.${n}`).toMatch(/^-?[0-9.]+em$/); expect(used, `tracking.${n} is unused: remove it`).toContain(`var(--type-tracking-${n})`); }
  });

  it("a weight set beside a role's size is that role's weight or its emphasized weight", () => {
    const pairs: string[] = [];
    const check = (block: string, weight: RegExp) => {
      const role = block.match(/--type-([a-z0-9-]+)-size/)?.[1];
      const w = block.match(weight)?.[1];
      if (!role || !w || !tokens.roles[role]) return;
      const r = tokens.roles[role];
      if (Number(w) !== r.weight && Number(w) !== r.emphasis) pairs.push(`${role}@${w}`);
    };
    for (const f of css.filter((f) => !f.endsWith("typography.css"))) for (const m of strip(fs.readFileSync(f, "utf8")).matchAll(/\{[^{}]*\}/g)) check(m[0], /font-weight\s*:\s*(\d00)/);
    for (const f of code) { const t = fs.readFileSync(f, "utf8"); for (const m of t.matchAll(/fontSize\s*:/g)) check(enclosing(t, m.index), /fontWeight\s*:\s*[^,}]*?(\d00)/); }
    expectRatchet(tally(pairs), LEGACY_PAIRINGS, "this size and weight together are no role: pick the role whose weight you need");
  });

  it("print and e-mail (px by design) use the px values of the roles and the same weights", () => {
    // The board pack and the e-mail templates keep px (TYPOGRAPHY.md, section 7). Their sizes are the roles' sizes at 1rem = 16px; the fluid
    // page title may take any whole size in its range.
    const px = new Set<number>();
    for (const r of Object.values(tokens.roles)) {
      const rems = [...r.size.matchAll(/([0-9.]+)rem/g)].map((m) => Number(m[1]) * 16);
      if (r.size.startsWith("clamp")) for (let v = Math.ceil(Math.min(...rems)); v <= Math.max(...rems); v++) px.add(v);
      else px.add(rems[0]);
    }
    const bad: string[] = [];
    for (const f of ["features/overview/lib/boardPack.ts", "server/mail.ts"]) {
      const t = fs.readFileSync(path.join(SRC, f), "utf8");
      for (const m of t.matchAll(/font-size:\s*([0-9.]+)px/g)) if (!px.has(Number(m[1]))) bad.push(`${f} ${m[0]}`);
      for (const m of t.matchAll(/font-weight:\s*(\d00|bold(?:er)?)/g)) if (!tokens.weights.map(String).includes(m[1])) bad.push(`${f} ${m[0]}`);
    }
    expect(bad).toEqual([]);
  });

  it("text needed to complete a task is never one of the 12px roles (section 8)", () => {
    // caption, label-sm, overline and mono-sm are for short supplementary text. Error messages, field labels, help under a field and the
    // text inside inputs are read to complete a task, so they use body-sm (13px) or larger.
    const SMALL = /--type-(caption|label-sm|overline|mono-sm)-size/;
    const bad: string[] = [];
    for (const f of code.filter((f) => f.endsWith(".tsx"))) {
      const t = fs.readFileSync(f, "utf8");
      for (const m of t.matchAll(/<([a-z][a-z0-9]*)\b((?:[^>{]|\{(?:[^{}]|\{[^{}]*\})*\})*?)>/g)) {
        const task = /^(label|input|textarea|select)$/.test(m[1]) || /role="alert"/.test(m[2]);
        if (task && SMALL.test(m[2])) bad.push(`${rel(f)}:${t.slice(0, m.index).split("\n").length} <${m[1]}>`);
      }
    }
    const TASK_RULE = /(^|[\s>,+~])label\b|\.input\b|\.select\b|textarea|\.errmsg\b|\.help\b|\.auth-reqs\b|\.sw-hint\b/;
    for (const f of css.filter((f) => !f.endsWith("typography.css"))) for (const m of strip(fs.readFileSync(f, "utf8")).matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      const sel = m[1].trim().split("\n").pop()!.trim();
      if (TASK_RULE.test(sel) && SMALL.test(m[2])) bad.push(`${rel(f)} ${sel}`);
    }
    expect(bad, "use body-sm or label-md (13px) or larger for text a person must read to complete a task").toEqual([]);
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
