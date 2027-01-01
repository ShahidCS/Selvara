#!/usr/bin/env node
// Generates the access-control documents from one data source, so they always agree with each other:
//   docs/rbac/modules/<slug>.json   one file per module: the 10-role permission cells, the evidence for each rule, gaps, workflow facts
// Outputs:
//   docs/rbac-matrix.csv            the consolidated matrix for audit use (one row per module and action)
//   docs/rbac-matrix.md             the same matrix as one table
//   docs/rbac-source-map.md         where each rule is enforced: file and line, resolved from the cited text
//   docs/rbac-gap-report.md         findings (mismatches, missing checks, segregation-of-duties holes, logging gaps)
//   docs/guides/workflows/*.md      the user guide: one page per module (template sections, state diagram, permission table) and an index
//   README.md                       only the blocks between <!-- generated:NAME --> and <!-- /generated:NAME --> markers: the module index and
//                                   access table (from the module files), and the release, schema, migration range and framework catalogue
//                                   facts (from front-end/package.json, CHANGELOG.md, front-end/src/server/db.ts, supabase/migrations and the
//                                   framework data in front-end/src/data), so the README cannot go stale on them
// Every piece of evidence cites a file and an exact text in it; the line number is found at generation time, so a cited text that
// no longer exists fails the check instead of pointing at the wrong line. Deterministic (no timestamps). Run from the repository root.
//   node .github/scripts/generate-rbac.mjs            write the files
//   node .github/scripts/generate-rbac.mjs --check    exit 1 if a module file is invalid, a cited text is missing, or an output is out of date
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const DATA = "docs/rbac/modules";
const OUT = { csv: "docs/rbac-matrix.csv", matrix: "docs/rbac-matrix.md", sources: "docs/rbac-source-map.md", gaps: "docs/rbac-gap-report.md" };
/** One user-guide page per module, and their index (the README's module workflows section links here). */
const WORKFLOWS = "docs/guides/workflows";

/** The 10 role columns, always in this order. */
export const ROLES = [
  ["super", "Platform Super Admin"], ["support", "Platform Support"], ["admin", "Company Admin"], ["owner", "Control, Policy & Risk Owner"],
  ["analyst", "Risk Analyst"], ["employee", "Member"], ["auditor", "External Auditor"], ["vendor", "Vendor Contact"], ["viewer", "Trust Center Visitor"], ["billing", "Billing admin"],
];
/** Short column headings for the wide tables. */
const SHORT = { super: "Super Admin", support: "Support", admin: "Company Admin", owner: "Owner", analyst: "Risk Analyst", employee: "Member", auditor: "Auditor", vendor: "Vendor", viewer: "Visitor", billing: "Billing admin" };
export const STANDARD = ["View (list)", "View (detail)", "Create", "Edit", "Edit after approval", "Assign / reassign", "Submit for review", "Approve",
  "Reject / return", "Comment", "Upload attachment", "Download / export", "Archive", "Restore", "Soft delete", "Hard delete", "Change owner", "Bulk import", "Bulk edit"];
export const SYMBOL = { Y: "✅", C: "⚠️", N: "❌", NI: "N/I" };
const WORD = { Y: "allowed", C: "conditional", N: "denied", NI: "not implemented" };
const RISK = { H: "High", M: "Medium", L: "Low" };
/** Module order in every output (the README's module index uses the same order). */
export const ORDER = [
  "overview", "work", "reports", "frameworks", "controls", "evidence", "policies", "audits", "issues", "incidents", "risk", "people", "access", "ai",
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
    for (const k of ["objects", "states", "steps", "sod", "deletion", "notifications", "auditEvents", "edgeCases", "specific"]) if (!Array.isArray(m[k]) || !m[k].length) errs.push(`${m.slug}: ${k} must be a non-empty list`);
    if (!Array.isArray(m.transitions)) errs.push(`${m.slug}: transitions must be a list (empty when the module has no lifecycle)`);
    if ((m.edgeCases || []).length < 5) errs.push(`${m.slug}: edgeCases needs the five standard cases`);
    for (const t of m.transitions || []) if (!t.from || !t.to || !t.action || !t.by) errs.push(`${m.slug}: a transition needs from, to, action and by`);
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

/** Text for Markdown: outside \`code\`, < and > are escaped (GitHub would otherwise read "<kind>" as a tag and hide it). */
const md = (t) => String(t ?? "").split(/(`[^`]*`)/).map((x) => (x.startsWith("`") ? x : x.replace(/</g, "&lt;").replace(/>/g, "&gt;"))).join("");
const cell = (s) => md(String(s ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").trim());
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

/* "fixed" names the fixing release or PR; a value starting "Accepted risk" records a documented owner decision instead and is shown as written. */
const fixedText = (f, esc) => (/^Accepted risk/.test(f) ? esc(f) : `Fixed in ${esc(f)}`);

export function renderGaps(mods) {
  const all = mods.flatMap((m) => (m.gaps || []).map((g) => ({ ...g, module: g.withheld ? "—" : m.name, category: g.withheld ? "Withheld until fixed" : g.category })));
  const rank = { H: 0, M: 1, L: 2 };
  // open findings first, then those fixed since (with the release that fixed them), each by risk
  all.sort((a, b) => Number(!!a.fixed) - Number(!!b.fixed) || rank[a.risk] - rank[b.risk] || a.id.localeCompare(b.id));
  const status = (g) => (g.fixed ? fixedText(g.fixed, cell) : "Open");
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

/* ---------- the user guide: one page per module ---------- */
/** Prose for the user guide (the product is named Selvara throughout; code in `backticks` is left alone). */
const guide = (t) => md(String(t ?? ""));
const gcell = (t) => guide(String(t ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").trim());
/** Mermaid labels: no characters that end a statement or open markup. */
const mlabel = (t, max = 0) => { let x = String(t ?? "").replace(/\s+/g, " ").replace(/[:;#]/g, ",").replace(/"/g, "'").replace(/[{}<>[\]]/g, "").trim(); if (max && x.length > max) x = x.slice(0, max - 1).trimEnd() + "…"; return x; };
const START = /^\(?(none|new|start|nothing|no record|\[\*\])\)?$/i;
/** stateDiagram-v2 for a module: every named state, and every transition with who may trigger it. An endpoint written as "A or B" becomes
 *  one edge from each named state; any other endpoint that is not a state is shown as its own node. */
export function stateDiagram(m) {
  const names = (m.states || []).map((x) => x.name); const ids = new Map();
  const id = (n) => { if (START.test(n.trim())) return "[*]"; const key = n.trim().toLowerCase(); if (!ids.has(key)) ids.set(key, { id: `s${ids.size}`, name: n.trim() }); return ids.get(key).id; };
  names.forEach(id);
  const ends = (n) => { const parts = String(n).split(/\s+or\s+|\s*,\s*/).map((x) => x.trim()).filter(Boolean); const known = (x) => names.some((y) => y.toLowerCase() === x.toLowerCase());
    return parts.length > 1 && parts.every(known) ? parts : [String(n)]; };
  const lines = ["stateDiagram-v2", "    direction LR"];
  const edges = [];
  for (const t of m.transitions || []) for (const f of ends(t.from)) for (const to of ends(t.to)) edges.push(`    ${id(f)} --> ${id(to)} : ${mlabel(t.action, 60)} (${mlabel(t.by, 60)})`);
  for (const { id: i, name } of ids.values()) lines.push(`    state "${mlabel(name)}" as ${i}`);
  return [...lines, ...edges].join("\n");
}
/** The row that says who can open a module: "View (list)", or "View (detail)" when the module has no list view (every cell N/I), so a built module is never shown as not implemented. */
const openRow = (m) => (Object.values(m.actions[0].cells).every((c) => c === "NI") && m.actions.find((a) => a.action === "View (detail)")) || m.actions[0];

const who = (m) => ROLES.filter(([k]) => ["Y", "C"].includes(openRow(m).cells?.[k])).map(([, n]) => n);
export function renderWorkflow(m) {
  const P = [];
  P.push(`# ${guide(m.name)}\n\n> Part of the Selvara user guide ([all modules](README.md)). Generated by \`.github/scripts/generate-rbac.mjs\` from \`docs/rbac/modules/${m.slug}.json\`; the permission table is the module's rows of the [access-control matrix](../../rbac-matrix.md). Do not edit by hand.\n> Draft for review: this describes the code as built and requires technical, security and management review before it is relied on.\n`);
  P.push(`**Where:** ${guide(m.area)}${(m.routes || []).length ? ` · ${m.routes.map((r) => `\`${r}\``).join(", ")}` : ""}  \n**Who can open it:** ${who(m).length ? who(m).map(guide).join(", ") : "nobody (not implemented)"}${who(m).some((n) => ["C"].includes(m.actions[0].cells[ROLES.find(([, x]) => x === n)[0]])) ? " (some with conditions, see the permissions)" : ""}.\n`);
  P.push(`## 1. Purpose\n\n${guide(m.purpose)}\n`);
  P.push(`## 2. Key objects and fields\n\n${m.objects.map((o) => `**${guide(o.name)}**${o.ownedBy ? ` (owned by ${guide(o.ownedBy)})` : ""}\n\n${(o.fields || []).map((f) => `- ${guide(f)}`).join("\n")}`).join("\n\n")}\n`);
  P.push(`## 3. Lifecycle states\n\n| State | Meaning |\n|---|---|\n${m.states.map((x) => `| ${gcell(x.name)} | ${gcell(x.meaning)} |`).join("\n")}\n\n${m.transitions.length ? `\`\`\`mermaid\n${stateDiagram(m)}\n\`\`\`\n\n| From | To | Action | Who can do it |\n|---|---|---|---|\n${m.transitions.map((t) => `| ${gcell(t.from)} | ${gcell(t.to)} | ${gcell(t.action)} | ${gcell(t.by)} |`).join("\n")}` : "Records here have no lifecycle of their own: nothing moves between states."}\n`);
  P.push(`## 4. Step-by-step workflow\n\n${m.steps.map((x, i) => `${i + 1}. ${guide(x)}`).join("\n")}\n`);
  P.push(`## 5. Permissions\n\n${LEGEND} The rule behind each row, with the file and line, is in the [source map](../../rbac-source-map.md#${anchor(m.name)}). Actions marked * are specific to this module.\n\n${permissionTable(m)}\n`);
  P.push(`## 6. Approval and segregation of duties\n\n${m.sod.map((x) => `- ${guide(x)}`).join("\n")}\n`);
  P.push(`## 7. Delete and retention\n\n${m.deletion.map((x) => `- ${guide(x)}`).join("\n")}\n`);
  P.push(`## 8. Notifications\n\n| Trigger | Who receives it | Channel |\n|---|---|---|\n${m.notifications.map((x) => `| ${gcell(x.trigger)} | ${gcell(x.recipients)} | ${gcell(x.channel)} |`).join("\n")}\n`);
  P.push(`## 9. Audit log events\n\nEvery entry is written to the company's (or, in the Admin Console, the platform's) hash-chained audit log with the actor, the time and the target; the fields below are what each event adds.\n\n| Event | When | Fields captured |\n|---|---|---|\n${m.auditEvents.map((x) => `| ${gcell(x.event)} | ${gcell(x.when)} | ${gcell(x.fields)} |`).join("\n")}\n`);
  P.push(`## 10. Edge cases\n\n| Case | What happens |\n|---|---|\n${m.edgeCases.map((x) => `| ${gcell(x.case)} | ${gcell(x.behaviour)} |`).join("\n")}\n`);
  P.push(`## Questions this module must answer\n\n${m.specific.map((x) => `**${guide(x.q)}**\n\n${guide(x.a)}`).join("\n\n")}\n`);
  if ((m.demoDifferences || []).length) P.push(`## In the demonstration build\n\nThe public demonstration runs on synthetic data in the browser. Where it differs from production:\n\n${m.demoDifferences.map((x) => `- ${guide(x)}`).join("\n")}\n`);
  const gaps = (m.gaps || []).filter((g) => !g.withheld);
  P.push(`## Known gaps\n\n${gaps.length ? `From the [gap report](../../rbac-gap-report.md):\n\n| ID | Risk | Status | Finding |\n|---|---|---|---|\n${gaps.map((g) => `| ${g.id} | ${RISK[g.risk]} | ${g.fixed ? fixedText(g.fixed, gcell) : "Open"} | ${gcell(g.title)} |`).join("\n")}` : "None recorded in the [gap report](../../rbac-gap-report.md)."}\n`);
  return P.join("\n");
}
export function renderWorkflowIndex(mods) {
  const areas = [...new Set(mods.map((m) => m.area))];
  const first = (t) => { const x = String(t).split(/(?<=\.)\s/)[0]; return x.length > 220 ? x.slice(0, 219) + "…" : x; };
  return `# Module workflows\n\n> Part of the Selvara user guide (see the [README](../../../README.md#5-module-workflows)). Generated by \`.github/scripts/generate-rbac.mjs\` from \`docs/rbac/modules/*.json\`. Do not edit by hand.\n> Draft for review: this describes the code as built and requires technical, security and management review before it is relied on.\n\nEach page stands on its own and follows the same template: purpose, key objects, lifecycle states (with a state diagram), the step-by-step workflow, the permission table for the 10 roles in the code, approval and segregation-of-duties rules, delete and retention rules, notifications, audit log events, edge cases, the module's own questions, and its known gaps. The permission tables are the rows of the [access-control matrix](../../rbac-matrix.md).\n\n${areas.map((a) => `## ${guide(a)}\n\n| Module | Route | What it is for |\n|---|---|---|\n${mods.filter((m) => m.area === a).map((m) => `| [${gcell(m.name)}](${m.slug}.md) | ${(m.routes || []).map((r) => `\`${r}\``).join(", ") || "—"} | ${gcell(first(m.purpose))} |`).join("\n")}`).join("\n\n")}\n`;
}

/* ---------- README: two generated blocks between markers (the rest of the README is written by hand) ---------- */
const README = "README.md";
const block = (text, name, body) => {
  const open = `<!-- generated:${name} -->`, close = `<!-- /generated:${name} -->`;
  const i = text.indexOf(open), j = text.indexOf(close);
  if (i < 0 || j < i) throw new Error(`README.md is missing the ${open} ... ${close} markers`);
  return text.slice(0, i + open.length) + `\n${body}\n` + text.slice(j);
};
/** The same as block, for a marker pair inside one line (a badge, a sentence, a table cell): no line breaks are added. */
const inline = (text, name, body) => {
  const open = `<!-- generated:${name} -->`, close = `<!-- /generated:${name} -->`;
  let out = text, from = 0, n = 0;
  for (;;) {
    const i = out.indexOf(open, from); if (i < 0) break;
    const j = out.indexOf(close, i); if (j < 0) break;
    out = out.slice(0, i + open.length) + body + out.slice(j); from = i + open.length + body.length + close.length; n++;
  }
  if (!n) throw new Error(`README.md is missing the ${open} ... ${close} markers`);
  return out;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Facts the README states that come from the code and the release notes, never typed by hand. Throws when the sources disagree. */
export function readmeFacts() {
  const version = JSON.parse(readFileSync("front-end/package.json", "utf8")).version;
  const rel = /^## \[(\d+\.\d+\.\d+)\] - (\d{4})-(\d{2})-(\d{2})$/m.exec(readFileSync("CHANGELOG.md", "utf8"));
  if (!rel) throw new Error("CHANGELOG.md has no released version heading (## [x.y.z] - YYYY-MM-DD)");
  if (rel[1] !== version) throw new Error(`front-end/package.json is ${version} but the latest CHANGELOG release is ${rel[1]}`);
  const date = `${Number(rel[4])} ${MONTHS[Number(rel[3]) - 1]} ${rel[2]}`;
  const schema = Number(/export const SCHEMA_VERSION = (\d+);/.exec(readFileSync("front-end/src/server/db.ts", "utf8"))?.[1]);
  const migrations = readdirSync("supabase/migrations").filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  const first = migrations[0].slice(0, 4), last = migrations[migrations.length - 1].slice(0, 4);
  if (Number(last) !== schema) throw new Error(`the newest migration is ${last} but SCHEMA_VERSION in front-end/src/server/db.ts is ${schema}`);
  const reqs = JSON.parse(readFileSync("front-end/src/data/frameworkReqs.json", "utf8"));
  const frameworks = JSON.parse(readFileSync("front-end/src/data/seed.json", "utf8")).frameworks;
  for (const f of frameworks) if (!reqs[f.id]) throw new Error(`framework ${f.id} has no requirement catalogue in frameworkReqs.json`);
  const group = (f) => /^ISO/.test(f.name) ? "ISO / IEC" : /^NIST/.test(f.name) ? "NIST" : ({ EU: "European Union", UAE: "United Arab Emirates", KSA: "Saudi Arabia", Pakistan: "Pakistan" })[f.region] || "Industry";
  const GROUPS = ["ISO / IEC", "NIST", "Industry", "European Union", "United Arab Emirates", "Saudi Arabia", "Pakistan"];
  const count = (f) => reqs[f.id].r.length;
  const total = frameworks.reduce((n, f) => n + count(f), 0);
  const rows = GROUPS.map((g) => [g, frameworks.filter((f) => group(f) === g)]).filter(([, fs]) => fs.length)
    .map(([g, fs]) => `| ${g} | ${fs.map((f) => `${gcell(f.name)} (${count(f)})`).join(", ")} |`);
  return { version, date, schema, first, last, nFrameworks: frameworks.length, total: total.toLocaleString("en-GB"), rows };
}

export function renderReadme(mods) {
  const text0 = readFileSync(README, "utf8");
  const F = readmeFacts();
  const facts = [
    ["release-badge", `![Release: v${F.version}](https://img.shields.io/badge/release-v${F.version}-5b36e0)`],
    ["release", `v${F.version} (${F.date})`], // the release only: SCHEMA_VERSION on main may be ahead of the latest release; the migration range shows it
    ["migrations", `\`supabase/migrations/${F.first}\` to \`${F.last}\``],
    ["framework-counts", `**${F.nFrameworks} standards, regulations and frameworks** with **${F.total} modelled requirements**`],
  ];
  let text = facts.reduce((t, [name, body]) => inline(t, name, body), text0);
  text = block(text, "framework-table", `| Group | Frameworks (requirements modelled) |\n|---|---|\n${F.rows.join("\n")}`);
  const access = `| Module | ${ROLES.map(([k]) => SHORT[k]).join(" | ")} |\n|---|${ROLES.map(() => "---").join("|")}|\n${mods.map((m) => `| [${gcell(m.name)}](docs/guides/workflows/${m.slug}.md) | ${ROLES.map(([k]) => SYMBOL[openRow(m).cells[k]]).join(" | ")} |`).join("\n")}`;
  const areas = [...new Set(mods.map((m) => m.area))];
  const index = areas.map((a) => `- **${guide(a)}:** ${mods.filter((m) => m.area === a).map((m) => `[${guide(m.name)}](docs/guides/workflows/${m.slug}.md)`).join(" · ")}`).join("\n");
  return block(block(text, "module-access", access), "module-index", index);
}

export const anchor = (s) => s.toLowerCase().replace(/[^\w\- ]/g, "").trim().replace(/ /g, "-");

function main() {
  const mods = loadModules();
  const errs = validate(mods);
  if (errs.length) { console.error(`Access-control data has ${errs.length} problem(s):\n` + errs.map((e) => "  " + e).join("\n")); process.exit(1); }
  const outputs = { [OUT.csv]: renderCsv(mods), [OUT.matrix]: renderMatrix(mods), [OUT.sources]: renderSources(mods), [OUT.gaps]: renderGaps(mods), [README]: renderReadme(mods),
    [`${WORKFLOWS}/README.md`]: renderWorkflowIndex(mods), ...Object.fromEntries(mods.map((m) => [`${WORKFLOWS}/${m.slug}.md`, renderWorkflow(m)])) };
  mkdirSync(WORKFLOWS, { recursive: true });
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
