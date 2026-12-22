#!/usr/bin/env node
// Advisory scan of the Vercel CLI's native binary (EX-04, restated 2026-12-22).
// usage: node scan-cli-binary.mjs <binary> <out.json> [<semver module dir>]
//
// On Linux the `vercel` package runs a prebuilt native binary with its libraries compiled in, so `npm audit` of
// .github/vercel-cli (the npm tree) does not see the code that runs. This script reads the npm package names and versions
// the binary carries (the `node_modules/.pnpm/<name>@<version>` paths its bundler leaves in it), asks the npm registry's
// bulk advisory endpoint (the source `npm audit` itself uses) for their advisories, keeps those whose vulnerable range
// includes a version found, and writes them in `npm audit --json` form for check-tooling-audit.mjs, so the same baseline,
// review dates and Critical rule apply.
//
// Fails closed: an unreadable binary, too few packages found (the binary's layout changed, so the scan would see nothing)
// or an unreachable registry is an error, never an empty report. Limit: a library compiled in without its package path
// is not seen. The package list is written to the job summary as evidence.
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";

const MIN_PACKAGES = 50; // the 65.12.1 binary carries about 1,000 package versions; far fewer means the layout changed
const REGISTRY = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk";

const [binPath, outPath, semverDir = path.join(process.cwd(), "node_modules")] = process.argv.slice(2);
if (!binPath || !outPath) { console.error("usage: scan-cli-binary.mjs <binary> <out.json> [<node_modules dir with semver>]"); process.exit(2); }
const semver = createRequire(path.resolve(semverDir, "noop.js"))("semver");

const buf = readFileSync(binPath);
const sha256 = createHash("sha256").update(buf).digest("hex");
const text = buf.toString("latin1");
// pnpm store paths: node_modules/.pnpm/<name>@<version>[_peer...]/node_modules/<name>/...; a scope is written "@scope+name".
const re = /node_modules\/\.pnpm\/((?:@[a-z0-9][a-z0-9._~-]*\+)?[a-z0-9][a-z0-9._~-]*)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?=[_/])/g;
const found = new Map(); // name -> Set(version)
const add = (name, v) => { if (!semver.valid(v)) return; if (!found.has(name)) found.set(name, new Set()); found.get(name).add(v); };
for (const m of text.matchAll(re)) add(m[1].replace("+", "/"), m[2]);
// Second source: package manifests compiled into the binary ("name": "<pkg>", then "version": "<v>" in the same object), for
// packages it references by a plain node_modules/<pkg>/ path without a version (tar, for example). Only names the binary
// references as packages are read, so unrelated strings cannot add entries.
const known = new Set([...found.keys(), ...[...text.matchAll(/node_modules\/((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)\//g)].map((m) => m[1])]);
for (const m of text.matchAll(/"name":\s*"((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)"/g)) {
  if (!known.has(m[1])) continue;
  const v = text.slice(m.index, m.index + 600).match(/"version":\s*"(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)"/);
  if (v) add(m[1], v[1]);
}
const pkgCount = [...found.values()].reduce((n, s) => n + s.size, 0);
if (pkgCount < MIN_PACKAGES) {
  console.error(`FAIL: only ${pkgCount} package versions found in ${binPath}; the binary's layout may have changed, so this scan would miss what runs.`);
  process.exit(1);
}

// The bulk endpoint takes { name: [versions] } and returns every advisory for each named package.
const advisories = {};
const names = [...found.keys()].sort();
for (let i = 0; i < names.length; i += 100) {
  const body = Object.fromEntries(names.slice(i, i + 100).map((n) => [n, [...found.get(n)]]));
  let res;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { res = await fetch(REGISTRY, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) }); if (res.ok) break; }
    catch (e) { res = { ok: false, status: String(e?.message || e) }; }
    await new Promise((r) => setTimeout(r, attempt * 2000));
  }
  if (!res.ok) { console.error(`FAIL: the npm advisory endpoint did not answer (${res.status}); the binary could not be checked.`); process.exit(1); }
  Object.assign(advisories, await res.json());
}

// npm audit --json shape, as check-tooling-audit.mjs reads it: vulnerabilities[name].via[] with url, severity, name, title.
const vulnerabilities = {};
const counts = {};
for (const [name, list] of Object.entries(advisories)) {
  const versions = [...(found.get(name) || [])];
  for (const a of list) {
    const hit = versions.filter((v) => semver.satisfies(v, a.vulnerable_versions, { includePrerelease: true }));
    if (!hit.length) continue;
    counts[a.severity] = (counts[a.severity] || 0) + 1;
    const entry = (vulnerabilities[name] ||= { name, source: "cli-binary", versions: [], via: [] });
    for (const v of hit) if (!entry.versions.includes(v)) entry.versions.push(v);
    entry.via.push({
      source: a.id, name, title: `${a.title} (in the CLI binary: ${name}@${hit.join(", ")})`, url: a.url, severity: a.severity, range: a.vulnerable_versions,
    });
  }
}
writeFileSync(outPath, JSON.stringify({ binary: { path: binPath, sha256, packages: pkgCount }, vulnerabilities }, null, 2) + "\n");

const summary = [`### CLI binary scan`, ``,
  `Binary \`${path.basename(binPath)}\`, sha256 \`${sha256}\`: ${pkgCount} package versions found (${found.size} packages).`,
  `Advisory hits by severity: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}.`, ``,
  `<details><summary>Packages found in the binary</summary>`, ``,
  names.map((n) => `${n}@${[...found.get(n)].sort(semver.compare).join(", ")}`).join("  \n"), ``, `</details>`, ``].join("\n");
console.log(summary.split("<details>")[0].trim());
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
