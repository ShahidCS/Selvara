#!/usr/bin/env node
// Generates the access-control documents from one data source, so they always agree with each other:
//   docs/rbac/modules/<slug>.json   one file per module: the 9-role permission cells, the evidence for each rule, gaps, workflow facts
// Outputs:
//   docs/rbac-matrix.csv            the consolidated matrix for audit use (one row per module and action)
//   docs/rbac-matrix.md             the same matrix as one table
//   docs/rbac-source-map.md         where each rule is enforced: file and line, resolved from the cited text
//   docs/rbac-gap-report.md         findings (mismatches, missing checks, segregation-of-duties holes, logging gaps)
// Every piece of evidence cites a file and an exact text in it; the line number is found at generation time, so a cited text that
// no longer exists fails the check instead of pointing at the wrong line. Deterministic (no timestamps). Run from the repository root.
//   node .github/scripts/generate-rbac.mjs            write the files
//   node .github/scripts/generate-rbac.mjs --check    exit 1 if a module file is invalid, a cited text is missing, or an output is out of date
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const DATA = "docs/rbac/modules";
const OUT = { csv: "docs/rbac-matrix.csv", matrix: "docs/rbac-matrix.md", sources: "docs/rbac-source-map.md", gaps: "docs/rbac-gap-report.md" };

/** The 9 role columns, always in this order. */
export const ROLES = [
  ["super", "Platform Super Admin"], ["support", "Platform Support"], ["admin", "Company Admin"], ["owner", "Control, Policy & Risk Owner"],
  ["analyst", "Risk Analyst"], ["employee", "Employee"], ["auditor", "External Auditor"], ["vendor", "Vendor Contact"], ["viewer", "Trust Center Viewer"],
];
/** Short column headings for the wide tables. */
const SHORT = { super: "Super Admin", support: "Support", admin: "Company Admin", owner: "Owner", analyst: "Risk Analyst", employee: "Employee", auditor: "Auditor", vendor: "Vendor", viewer: "Viewer" };
export const STANDARD = ["View (list)", "View (detail)", "Create", "Edit", "Edit after approval", "Assign / reassign", "Submit for review", "Approve",
  "Reject / return", "Comment", "Upload attachment", "Download / export", "Archive", "Restore", "Soft delete", "Hard delete", "Change owner", "Bulk import", "Bulk edit"];
export const SYMBOL = { Y: "✅", C: "⚠️", N: "❌", NI: "N/I" };
const WORD = { Y: "allowed", C: "conditional", N: "denied", NI: "not implemented" };
const RISK = { H: "High", M: "Medium", L: "Low" };
/** Module order in every output (the README's module index uses the same order). */
export const ORDER = [
  "overview", "work", "reports", "frameworks", "controls", "evidence", "policies", "audits", "issues", "risk", "people", "access", "ai",
  "vendors", "questionnaires", "vendor-portal", "commitments", "trust", "trust-public", "team", "integrations", "api", "assistant", "billingws",
  "auditlog", "ropa", "appsec", "account", "help", "admin-customers", "admin-billing", "admin-rates", "admin-mfa", "admin-auditlog",
  "admin-elevation", "admin-security",
];

const fileCache = new Map();
const text = (f) => { if (!fileCache.has(f)) fileCache.set(f, existsSync(f) ? readFileSync(f, "utf8") : null); return fileCache.get(f); };
/** Line (1-based) of the first occurrence of `find` in `file`, or 0 when the file or the text is missing. */
const lineOf = (file, find) => { const t = text(file); if (t === null || !find) return 0; const i = t.indexOf(find); return i < 0 ? 0 : t.slice(0, i).split("\n").length; };

export function loadModules() {
  const files = existsSync(DATA) ? readdirSync(DATA).filter((f) => f.endsWith(".json")).sort() : [];
  const mods = files.map((f) => ({ file: `${DATA}/${f}`, ...JSON.parse(readFileSync(`${DATA}/${f}`, "utf8")) }));
  const pos = (s) => { const i = ORDER.indexOf(s); return i < 0 ? ORDER.length : i; };
  return mods.sort((a, b) => pos(a.slug) - pos(b.slug) || a.slug.localeCompare(b.slug));
}

/** Every problem with the data, as readable lines. */
export function validate(mods) {
  const errs = []; const gapIds = new Set();
  const ev = (m, where, s) => {
    if (!s || typeof s.file !== "string" || typeof s.find !== "string" || !s.find) { errs.push(`${m.slug}: ${where}: evidence needs file and find`); return; }
    if (text(s.file) === null) errs.push(`${m.slug}: ${where}: file not found: ${s.file}`);
    else if (!lineOf(s.file, s.find)) errs.push(`${m.slug}: ${where}: text not found in ${s.file}: ${JSON.stringify(s.find)}`);
  };
  for (const m of mods) {
    if (`${DATA}/${m.slug}.json` !== m.file) errs.push(`${m.file}: the file name must be the slug (${m.slug}.json)`);
    if (!ORDER.includes(m.slug)) errs.push(`${m.slug}: not in ORDER`);
    for (const k of ["name", "area", "purpose"]) if (!m[k]) errs.push(`${m.slug}: missing ${k}`);
    const acts = m.actions || [];
    STANDARD.forEach((a, i) => { if (acts[i]?.action !== a) errs.push(`${m.slug}: action ${i + 1} must be "${a}" (found "${acts[i]?.action}")`); });
    acts.slice(STANDARD.length).forEach((a) => { if (!a.extra) errs.push(`${m.slug}: "${a.action}" is not a standard action, so it needs "extra": true`); });
    const seen = new Set();
    for (const a of acts) {
      if (seen.has(a.action)) errs.push(`${m.slug}: duplicate action "${a.action}"`); seen.add(a.action);
      for (const [k] of ROLES) {
        const v = a.cells?.[k];
        if (!(v in SYMBOL)) errs.push(`${m.slug}: "${a.action}": cell ${k} is ${JSON.stringify(v)} (use Y, C, N or NI)`);
        if (v === "C" && !a.notes?.[k]) errs.push(`${m.slug}: "${a.action}": ${k} is conditional but has no note`);
      }
      for (const k of Object.keys(a.cells || {})) if (!ROLES.some(([r]) => r === k)) errs.push(`${m.slug}: "${a.action}": unknown role ${k}`);
      for (const k of Object.keys(a.notes || {})) if (!ROLES.some(([r]) => r === k)) errs.push(`${m.slug}: "${a.action}": note for unknown role ${k}`);
      const ni = ROLES.every(([k]) => a.cells?.[k] === "NI");
      if (!ni && !(a.sources || []).length) errs.push(`${m.slug}: "${a.action}": no evidence`);
      (a.sources || []).forEach((s, i) => ev(m, `"${a.action}" source ${i + 1}`, s));
    }
    for (const g of m.gaps || []) {
      if (!/^GAP-\d{3}$/.test(g.id || "")) errs.push(`${m.slug}: gap "${g.title}" needs an id like GAP-001`);
      else if (gapIds.has(g.id)) errs.push(`${m.slug}: duplicate gap id ${g.id}`); else gapIds.add(g.id);
      if (!(g.risk in RISK)) errs.push(`${m.slug}: ${g.id}: risk must be H, M or L`);
      // A finding that is not fixed yet and could be used against the product is withheld: only its id and risk are published here
      // (the repository is public; SECURITY.md asks for time to fix before disclosure). Its details are kept with the owner.
      if (g.fixed !== undefined && (typeof g.fixed !== "string" || !g.fixed)) errs.push(`${m.slug}: ${g.id}: fixed must name the release (for example "v0.4.6 (#158)")`);
      if (g.withheld) { if (Object.keys(g).some((k) => !["id", "risk", "withheld"].includes(k))) errs.push(`${m.slug}: ${g.id}: a withheld finding carries only id, risk and withheld`); continue; }
      for (const k of ["title", "category", "description", "recommendation"]) if (!g[k]) errs.push(`${m.slug}: ${g.id}: missing ${k}`);
      if (!(g.evidence || []).length) errs.push(`${m.slug}: ${g.id}: no evidence`);
      (g.evidence || []).forEach((s, i) => ev(m, `${g.id} evidence ${i + 1}`, s));
    }
  }
  return errs;
}

const cell = (s) => String(s ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
const roleName = (k) => ROLES.find(([r]) => r === k)[1];
const conditions = (a) => ROLES.filter(([k]) => a.notes?.[k]).map(([k, n]) => `${n}: ${a.notes[k]}`).join(" · ");
/** A link from a file in docs/ to the cited line. */
const link = (s, from = "docs") => { const l = lineOf(s.file, s.find); const rel = "../".repeat(from.split("/").length) + s.file; return `[${s.file.replace(/^front-end\//, "")}:${l}](${rel}#L${l})`; };
const csvq = (v) => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

const HEAD = (title, intro) => `# ${title}\n\n> Generated by \`.github/scripts/generate-rbac.mjs\` from \`docs/rbac/modules/*.json\`. Do not edit by hand: change the module file and run the script.\n> Draft for review: access-control documentation requires technical, security and management review before it is relied on.\n\n${intro}\n`;
const LEGEND = "Legend: ✅ allowed · ⚠️ conditional (the condition is in the notes) · ❌ denied · N/I not implemented. Columns are the roles that exist in the code; a rule about one record (its owner, its last editor, an engagement) is a condition, not a role.";

export function renderCsv(mods) {
  const head = ["module_slug", "module", "area", "action", "module_specific", ...ROLES.map(([k]) => k), "conditions", "evidence"];
  const rows = [head.join(",")];
  for (const m of mods) for (const a of m.actions) {
    rows.push([m.slug, m.name, m.area, a.action, a.extra ? "yes" : "no", ...ROLES.map(([k]) => WORD[a.cells[k]]), conditions(a),
      (a.sources || []).map((s) => `${s.file}:${lineOf(s.file, s.find)}`).join(" ")].map(csvq).join(","));
  }
  return rows.join("\n") + "\n";
}

export function permissionTable(m, { withModule = false } = {}) {
  const cols = [...(withModule ? ["Module"] : []), "Action", ...ROLES.map(([k]) => SHORT[k]), "Notes / conditions"];
  const out = [`| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`];
  for (const a of m.actions) out.push(`| ${[...(withModule ? [cell(m.name)] : []), cell(a.action) + (a.extra ? " *" : ""), ...ROLES.map(([k]) => SYMBOL[a.cells[k]]), cell(conditions(a)) || "—"].join(" | ")} |`);
  return out.join("\n");
}

export function renderMatrix(mods) {
  const body = mods.map((m) => permissionTable(m, { withModule: true }).split("\n").slice(2).join("\n")).join("\n");
  const head = permissionTable({ actions: [] }, { withModule: true });
  return HEAD("Access-control matrix", `${LEGEND} Actions marked * are specific to that module. The same data, with the evidence for each row, is in [rbac-source-map.md](rbac-source-map.md) and, for audit use, [rbac-matrix.csv](rbac-matrix.csv). Each module's workflow page repeats its rows.\n\nRoles: ${ROLES.map(([k, n]) => `**${SHORT[k]}** = ${n} (\`${k}\`)`).join(" · ")}.`) + `\n${head}\n${body}\n`;
}

export function renderSources(mods) {
  const parts = [HEAD("Access-control source map", `Where each rule in the [access-control matrix](rbac-matrix.md) is enforced. Each link opens the line in the code that the rule rests on (the server route and its guard, the shared rule, or the database policy). Line numbers are found from the cited text each time this file is generated.`)];
  parts.push(`## Modules\n\n${mods.map((m) => `- [${m.name}](#${anchor(m.name)}) (${m.area})`).join("\n")}\n`);
  for (const m of mods) {
    parts.push(`## ${m.name}\n\n${m.area}${(m.routes || []).length ? ` · ${m.routes.map((r) => `\`${r}\``).join(", ")}` : ""}\n\n| Action | Evidence |\n|---|---|`);
    for (const a of m.actions) {
      const ev = (a.sources || []).map((s) => `${link(s)} ${cell(s.what)}`).join("<br>");
      parts.push(`| ${cell(a.action)}${a.extra ? " *" : ""} | ${ev || "Not implemented: no route or function for this action."} |`);
    }
    parts.push("");
  }
  return parts.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function renderGaps(mods) {
  const all = mods.flatMap((m) => (m.gaps || []).map((g) => ({ ...g, module: g.withheld ? "—" : m.name, category: g.withheld ? "Withheld until fixed" : g.category })));
  const rank = { H: 0, M: 1, L: 2 };
  // open findings first, then those fixed since (with the release that fixed them), each by risk
  all.sort((a, b) => Number(!!a.fixed) - Number(!!b.fixed) || rank[a.risk] - rank[b.risk] || a.id.localeCompare(b.id));
  const status = (g) => (g.fixed ? `Fixed in ${cell(g.fixed)}` : "Open");
  const count = (f) => all.filter(f).length;
  const cats = [...new Set(all.map((g) => g.category))].sort();
  const held = count((g) => g.withheld);
  const parts = [HEAD("Access-control gap and security findings", `Findings from reading the code module by module for the [access-control matrix](rbac-matrix.md): permission mismatches between the screens and the server, missing server-side checks, segregation-of-duties holes, deletions, actions missing from the audit log, cross-company risks, and behaviour a document describes that the code does not implement. Each finding cites the code it rests on.\n\nRisk: **High** = a security or segregation-of-duties failure someone could use now · **Medium** = a control weaker than documented, or a sensitive action not logged · **Low** = consistency, user experience or documentation.`)];
  parts.push(`## Summary\n\n| Risk | Open | Fixed | Findings |\n|---|---|---|---|\n${["H", "M", "L"].map((r) => `| ${RISK[r]} | ${count((g) => g.risk === r && !g.fixed)} | ${count((g) => g.risk === r && !!g.fixed)} | ${count((g) => g.risk === r)} |`).join("\n")}\n| **Total** | **${count((g) => !g.fixed)}** | **${count((g) => !!g.fixed)}** | **${all.length}** |\n\n| Category | Findings |\n|---|---|\n${cats.map((c) => `| ${cell(c)} | ${count((g) => g.category === c)} |`).join("\n")}\n`);
  if (held) parts.push(`${held === 1 ? "One finding is" : `${held} findings are`} withheld until fixed: the repository is public, and [SECURITY.md](../SECURITY.md) asks for time to fix an issue before it is disclosed. The details have been given to the repository owner; each is added here, with its evidence, once the fix is released.\n`);
  parts.push(`## Findings\n\nA fixed finding keeps its description of the behaviour before the fix; its evidence points to the code that fixes it.\n\n| ID | Module | Category | Description | Evidence | Risk | Status | Recommendation |\n|---|---|---|---|---|---|---|---|`);
  for (const g of all) {
    if (g.withheld) { parts.push(`| ${g.id} | — | Withheld until fixed | Reported to the repository owner privately; published here once fixed. | — | ${RISK[g.risk]} | Open | — |`); continue; }
    parts.push(`| ${g.id} | ${cell(g.module)} | ${cell(g.category)} | **${cell(g.title)}.** ${cell(g.description)} | ${(g.evidence || []).map((s) => link(s)).join("<br>")} | ${RISK[g.risk]} | ${status(g)} | ${cell(g.recommendation)} |`);
  }
  if (!all.length) parts.push("| — | — | — | No findings. | — | — | — | — |");
  return parts.join("\n") + "\n";
}

export const anchor = (s) => s.toLowerCase().replace(/[^\w\- ]/g, "").trim().replace(/ /g, "-");

function main() {
  const mods = loadModules();
  const errs = validate(mods);
  if (errs.length) { console.error(`Access-control data has ${errs.length} problem(s):\n` + errs.map((e) => "  " + e).join("\n")); process.exit(1); }
  const outputs = { [OUT.csv]: renderCsv(mods), [OUT.matrix]: renderMatrix(mods), [OUT.sources]: renderSources(mods), [OUT.gaps]: renderGaps(mods) };
  if (process.argv.includes("--check")) {
    const stale = Object.entries(outputs).filter(([f, t]) => !existsSync(f) || readFileSync(f, "utf8") !== t).map(([f]) => f);
    if (stale.length) { console.error(`Out of date (run node .github/scripts/generate-rbac.mjs): ${stale.join(", ")}`); process.exit(1); }
    console.log(`Access-control documents are up to date: ${mods.length} modules, ${mods.reduce((n, m) => n + m.actions.length, 0)} actions, ${mods.reduce((n, m) => n + (m.gaps || []).length, 0)} findings.`);
    return;
  }
  for (const [f, t] of Object.entries(outputs)) writeFileSync(f, t);
  console.log(`Wrote ${Object.keys(outputs).join(", ")} (${mods.length} modules).`);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
