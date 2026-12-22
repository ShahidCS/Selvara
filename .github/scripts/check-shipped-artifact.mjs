#!/usr/bin/env node
// Verifies what is actually SHIPPED to browsers/hosting. usage: node check-shipped-artifact.mjs <dir> [<dir> ...]
//
// Why: the licence policy accepts two build-time-only exceptions (LGPL image binaries `@img/sharp-*`, CC-BY data
// `caniuse-lite`) on the grounds that none of their code is part of the deployed artefact. This check turns that
// claim into a verified fact on every build:
//   - no node_modules directories, no native addons (*.node), no file or content referring to sharp/libvips
//   - for a Vercel build output (directory name ends in "output"): server code is limited to the reviewed functions in
//     ALLOWED_FUNCTIONS. Every file a function bundle points to (`filePathMap` in its .vc-config.json, which Vercel
//     uploads with it) gets the same checks, no secret file (`.env`, `.env.*` except `.env.example`) may be included,
//     and every package in the bundle must carry a licence in BUNDLE_LICENCES. A new function, a native addon or a
//     package outside those licences fails the build and needs a licence and security review before this list changes.
//   - a licence outside BUNDLE_LICENCES passes only through an approved exception in .github/license-policy.json (the same
//     file check-licenses.mjs reads): one for that exact package and that licence, not past its review_by date. An SPDX
//     expression "A AND B" needs every part accepted, "A OR B" one; an expression mixing AND and OR fails closed.
//     `--policy <file>` reads another policy file (the tests); a missing or unreadable policy fails closed.
// Vercel's own `diagnostics/` metadata and Next's `cache/` directory are not shipped content and are skipped.
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, basename, extname, resolve, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Server functions that were reviewed (licences and security of their bundle). Paths relative to `<output>/functions`. */
const ALLOWED_FUNCTIONS = new Set([
  // Production authentication API (front-end/src/pages/api/[...path].ts). Reviewed 2026-11-16: 256 files from next,
  // react, react-dom, styled-jsx, client-only, @swc/helpers, tslib, iceberg-js and @supabase/* (MIT, Apache-2.0, 0BSD);
  // no native addons, no sharp/libvips, no secrets. See docs/security/EXCEPTIONS.md EX-02.
  // Re-reviewed 2026-11-18 for v0.1.7: adds pg, pg-pool, pg-protocol, pg-types, pg-connection-string, pg-int8, pg-cloudflare, pgpass,
  // postgres-array, postgres-bytea, postgres-date, postgres-interval, split2 and xtend (MIT or ISC; 374 files); still no native addons.
  "api/[...path].func",
]);
/** Licences a package inside a shipped function bundle may carry (permissive only). */
const BUNDLE_LICENCES = new Set(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD"]);

const args = process.argv.slice(2);
const pi = args.indexOf("--policy");
const policyPath = pi >= 0 ? args[pi + 1] : fileURLToPath(new URL("../license-policy.json", import.meta.url));
const dirs = pi >= 0 ? args.filter((_, i) => i !== pi && i !== pi + 1) : args;
if (!dirs.length || !policyPath) { console.error("usage: check-shipped-artifact.mjs [--policy <license-policy.json>] <dir> [<dir> ...]"); process.exit(2); }
const SKIP_DIRS = new Set(["diagnostics", "cache", "trace", "trace-build"]);
const TEXT_EXT = new Set([".js", ".mjs", ".cjs", ".json", ".html", ".css", ".map", ".txt", ".svg", ".xml"]);
const MARKERS = [/sharp-libvips/i, /@img\/sharp/i, /\blibvips\b/i];
const problems = [];
// Approved licence exceptions (.github/license-policy.json; docs/security/EXCEPTIONS.md), as check-licenses.mjs reads them.
const today = new Date().toISOString().slice(0, 10);
const globToRe = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$", "i");
let exceptions = [];
try { exceptions = (JSON.parse(readFileSync(policyPath, "utf8")).exceptions || []).map((e) => ({ ...e, re: globToRe(String(e.package)), expired: !(String(e.review_by) >= today), used: 0 })); }
catch { problems.push(`${policyPath}: licence policy missing or unreadable (the check fails closed)`); }
/** Why a bundled package's licence is not accepted, or null. */
function licenceProblem(name, licence) {
  const allowed = [...BUNDLE_LICENCES].join(", ");
  if (typeof licence !== "string" || !licence.trim()) return `package ${name} has licence ${JSON.stringify(licence)}, not one of ${allowed}`;
  const expr = licence.replace(/[()]/g, " ").trim();
  const and = /\bAND\b/.test(expr), or = /\bOR\b/.test(expr);
  if (and && or) return `package ${name} has licence ${JSON.stringify(licence)}, an expression mixing AND and OR: review it by hand`;
  const ids = expr.split(or ? /\s+OR\s+/ : /\s+AND\s+/).map((x) => x.trim());
  const verdicts = ids.map((id) => {
    if (BUNDLE_LICENCES.has(id)) return null;
    const exc = exceptions.find((e) => e.re.test(name) && (e.licenses || []).some((l) => String(l).toLowerCase() === id.toLowerCase()));
    if (!exc) return `${id} is not one of ${allowed} and no approved exception covers ${name}`;
    if (exc.expired) return `the exception for ${exc.package} (${id}) expired on ${exc.review_by}`;
    exc.used++; return null;
  });
  const bad = or ? (verdicts.some((v) => v === null) ? [] : verdicts) : verdicts.filter(Boolean);
  return bad.length ? `package ${name} has licence ${JSON.stringify(licence)}: ${bad.join("; ")}` : null;
}
let files = 0;
let bundled = 0;
const functions = [];

/** Checks that apply to any shipped file. */
function checkFile(p, st) {
  const name = basename(p);
  if (extname(name) === ".node") problems.push(`${p}: native addon is shipped`);
  if (/sharp|libvips/i.test(name)) problems.push(`${p}: file name refers to sharp/libvips`);
  if (TEXT_EXT.has(extname(name).toLowerCase()) && st.size < 8 * 1024 * 1024) {
    const text = readFileSync(p, "utf8");
    for (const m of MARKERS) if (m.test(text)) { problems.push(`${p}: content refers to ${m}`); break; }
  }
}

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue;
      if (name === "node_modules") { problems.push(`${p}: node_modules directory is shipped`); continue; }
      if (/sharp|libvips/i.test(name)) { problems.push(`${p}: directory name refers to sharp/libvips`); continue; }
      walk(p);
    } else {
      files++;
      checkFile(p, st);
    }
  }
}

/** Every `*.func` directory under a Vercel output's `functions` directory, as a path relative to it. */
function findFunctions(root, dir = root, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (!statSync(p).isDirectory()) continue;
    if (name.endsWith(".func")) out.push(relative(root, p).split(sep).join("/"));
    else findFunctions(root, p, out);
  }
  return out;
}

/** The package directory and name a bundled file belongs to (last node_modules segment), or null for app code. */
function packageOf(file) {
  const m = /^(.*node_modules\/(@[^/]+\/[^/]+|[^@/][^/]*))(?:\/|$)/.exec(file.split(sep).join("/"));
  return m ? { dir: m[1], name: m[2] } : null;
}

/** Applies the file checks to everything a function bundle points to, and checks each package's licence. */
function checkBundle(fn, funcDir, repoRoot) {
  const cfgPath = join(funcDir, ".vc-config.json");
  if (!existsSync(cfgPath)) { problems.push(`${funcDir}: no .vc-config.json (the check fails closed)`); return; }
  const map = JSON.parse(readFileSync(cfgPath, "utf8")).filePathMap || {};
  const packages = new Map();
  const visit = (src) => {
    const p = resolve(repoRoot, src);
    if (!existsSync(p)) { problems.push(`${fn}: bundled file ${src} does not exist (the check fails closed)`); return; }
    const st = statSync(p);
    if (st.isDirectory()) { for (const n of readdirSync(p)) visit(join(src, n)); return; }
    bundled++;
    const name = basename(p);
    if (/^\.env(\..+)?$/.test(name) && name !== ".env.example") problems.push(`${fn}: secret file ${src} is bundled`);
    if (/sharp|libvips/i.test(src)) problems.push(`${fn}: bundled path ${src} refers to sharp/libvips`);
    checkFile(p, st);
    const pkg = packageOf(src);
    if (pkg) packages.set(pkg.dir, pkg.name);
  };
  for (const src of Object.values(map)) visit(src);
  for (const [dir, name] of packages) {
    const pj = resolve(repoRoot, dir, "package.json");
    let licence = null;
    try { licence = JSON.parse(readFileSync(pj, "utf8")).license ?? null; } catch { /* missing or unreadable: fails below */ }
    const why = licenceProblem(name, licence); if (why) problems.push(`${fn}: ${why}`);
  }
}

for (const d of dirs) {
  if (!existsSync(d)) { problems.push(`${d}: does not exist (the check fails closed)`); continue; }
  const fnRoot = join(d, "functions");
  if (/output$/.test(basename(d)) && existsSync(fnRoot)) {
    // The Vercel output sits in <repo>/.vercel/output; bundle paths are relative to <repo>.
    const repoRoot = resolve(dirname(resolve(d)), "..");
    for (const fn of findFunctions(fnRoot)) {
      functions.push(fn);
      if (!ALLOWED_FUNCTIONS.has(fn)) { problems.push(`${join(fnRoot, fn)}: server function not reviewed. Review the licence and security of its bundle, then add it to ALLOWED_FUNCTIONS deliberately.`); continue; }
      checkBundle(fn, join(fnRoot, fn), repoRoot);
    }
  }
  walk(d);
}

if (problems.length) { console.error(`Shipped-artefact check FAILED (${problems.length}):\n` + problems.map((x) => "  " + x).join("\n")); process.exit(1); }
const used = exceptions.filter((e) => e.used).map((e) => `${e.package} (${e.licenses.join(", ")}, review by ${e.review_by})`);
const server = functions.length ? `; reviewed server functions: ${functions.join(", ")} (${bundled} bundled files, permissive licences${used.length ? `, approved exceptions: ${used.join("; ")}` : " only"})` : "; static content only";
const summary = `Shipped-artefact check OK: ${files} files in ${dirs.join(", ")}${server}; no node_modules directories, native addons, secret files or sharp/libvips.`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) { import("node:fs").then((fs) => fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n")); }
