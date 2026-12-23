#!/usr/bin/env node
// Guard for the deploy tooling (.github/vercel-cli). usage: node check-tooling-audit.mjs <npm-audit.json> <audit-baseline.json>
// Policy: a HIGH advisory fails unless it is in the baseline, and every baseline entry has an owner-approved review_by
// date; past that date the check fails until the entry is re-assessed. A CRITICAL advisory fails, with one exception
// (owner decision 2026-12-22, EX-04): a Critical found in the Vercel CLI's native binary passes when its baseline entry has
// "critical": true, "scope": "cli-binary", an "approval" record and an "assessed" date with review_by at most 30 days
// after it. A Critical in the npm tree is never accepted. Entries that are no longer reported are listed so they can be
// removed; an entry with "scope": "cli-binary" is only expected in the binary scan's report.
// Optional environment: TOOLING_AUDIT_LABEL names the source in the summary heading (for example "CLI binary");
// TOOLING_AUDIT_REPORT_ONLY=1 reports failures as warnings and exits 0 (used for the CLI binary scan until its entries
// are reviewed, EX-04).
import { readFileSync, appendFileSync } from "node:fs";

const [auditPath, basePath] = process.argv.slice(2);
if (!auditPath || !basePath) { console.error("usage: check-tooling-audit.mjs <npm-audit.json> <audit-baseline.json>"); process.exit(2); }
const audit = JSON.parse(readFileSync(auditPath, "utf8"));
const base = JSON.parse(readFileSync(basePath, "utf8"));
const today = new Date().toISOString().slice(0, 10);

const source = audit.binary ? "cli-binary" : "npm"; // scan-cli-binary.mjs writes a "binary" record; npm audit does not
const DAY = 86_400_000;
const found = new Map(); // advisory id -> { severity, pkg, title }
for (const [name, v] of Object.entries(audit.vulnerabilities || {})) {
  for (const via of v.via || []) {
    if (typeof via !== "object") continue;
    const id = (String(via.url || "").match(/GHSA-[a-z0-9-]+/i) || [`${via.name || name}:${via.source}`])[0].toUpperCase();
    if (via.severity === "high" || via.severity === "critical") found.set(id, { severity: via.severity, pkg: via.name || name, title: via.title || "" });
  }
}
const accepted = new Map((base.accepted || []).map((e) => [e.id.toUpperCase(), e]));
const failures = [];
for (const [id, a] of found) {
  const e = accepted.get(id);
  if (a.severity === "critical") {
    const why = criticalRefusal(e);
    if (why) { failures.push(`CRITICAL ${id} in ${a.pkg}: ${a.title} (${why})`); continue; }
  }
  if (!e) failures.push(`new HIGH advisory ${id} in ${a.pkg}: ${a.title}`);
  else if (e.review_by < today) failures.push(`baseline entry ${id} (${a.pkg}) expired on ${e.review_by}: re-assess it`);
}
const fixed = [...accepted.entries()].filter(([id, e]) => !found.has(id) && (e.scope ?? source) === source).map(([id]) => id);
const label = process.env.TOOLING_AUDIT_LABEL ? ` (${process.env.TOOLING_AUDIT_LABEL})` : "";
const reportOnly = process.env.TOOLING_AUDIT_REPORT_ONLY === "1";
const lines = [`### Deploy tooling audit${label}${reportOnly ? ", report only" : ""}`, ``,
  `${found.size} High/Critical advisory id(s) reported; ${[...found.keys()].filter((id) => accepted.has(id)).length} covered by the accepted baseline; ${failures.length} failure(s).`,
  fixed.length ? `\nNo longer reported (remove from the baseline): ${fixed.join(", ")}` : ""].join("\n");
console.log(lines);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines + "\n");
if (failures.length && reportOnly) {
  for (const f of failures) console.log(`::warning title=Deploy tooling audit${label} (report only)::${f}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\nNot yet blocking (EX-04):\n\n${failures.map((f) => "- " + f).join("\n")}\n`);
} else if (failures.length) { console.error("\n" + failures.map((f) => "  " + f).join("\n")); process.exit(1); }

/** Why a Critical is not accepted, or "" when its entry meets every condition of the binary-only exception. */
function criticalRefusal(e) {
  if (source !== "cli-binary") return "a Critical in the npm tree is never accepted";
  if (!e) return "not in the baseline";
  if (e.critical !== true || e.scope !== "cli-binary") return 'the entry needs "critical": true and "scope": "cli-binary"';
  if (!e.approval) return "the entry has no approval record";
  const assessed = Date.parse(e.assessed), review = Date.parse(e.review_by);
  if (!Number.isFinite(assessed) || !Number.isFinite(review)) return "the entry needs valid assessed and review_by dates";
  if (review - assessed > 30 * DAY) return `review_by ${e.review_by} is more than 30 days after assessed ${e.assessed}`;
  return "";
}
