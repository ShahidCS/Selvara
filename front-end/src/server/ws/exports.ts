/* Server-only. WS3 (owner decisions D6, D8, D10): one controlled, audited, server-built export per table, the company's export permission per
   module, and the bulk actions on selected rows.

   Export (POST ws/exports/<dataset>): deny by default, in this order: the dataset is known (404); the person's role opens its module (403);
   the company's export permission for that module includes the role (403); an external auditor has a live engagement (403; the list itself is
   already limited to the engagement's scope); the filter only uses keys the dataset knows (400); an export on the company's step-up list
   (phase 3c-1; by default the personal data and the workspace's own configuration) needs a step-up token issued to this session for exactly this
   export, used once (403, code STEP_UP_REQUIRED; server/stepup.ts). The rows are only those the person's list would show them:
   - Paging phase 2b: the lists read a page at a time (issues, evidence, risks, the account inventory: ws/query.ts) are read whole in the
     database with the table's own view (the same scope, tab, filters and search as the list; a view the list would refuse is refused here,
     400, before a step-up is used): the module's sweeps, then one read-only snapshot (repeatable read, read only) that counts the view and
     reads every record of it a batch at a time.
   - The other exports still run the module's own list route (and any further list the dataset needs, `also`), answered for this person,
     and the server applies the table's filter. Until phase 3 moves those lists to pages, an export whose list was longer than the store
     returns (store.ts WS_LIST_LIMIT, 5,000 records of a kind) is refused, never a file with part of the rows.
   Owner decision 1 of phase 2: an export of more than EXPORT_MAX_ROWS (25,000) rows or a file of more than EXPORT_MAX_BYTES (4 MB) is refused
   (400, code EXPORT_TOO_LARGE, the reason) and the refusal audited (`data.export.refused`: the dataset, the counts, the filters' names, never a
   value); never cut short. The server leaves a credential-named column empty (the response guard's field rule, responseGuard.ts), and
   (phase 3c-1c, owner decision 1) refuses the export when a cell looks like a secret (lib/secretPatterns.ts): a review record for company
   admins, the count and where in the answer, never a value (exportFlags.ts; an "Allow once" lets the same export run once with the values).
   It builds the file (every cell through the shared csvCell formula guard), writes the audit entry (who, which dataset, the filters, the row
   count, the file name; the entry's time is the server's) and only then answers with the file.

   Export permission (GET/POST ws/export-settings, company admins): kept in the company's workspace records (kind export-settings), no
   migration. Narrowing applies at once (export.permission.narrowed); widening is a four-eyes request (export.permission.widen) a different
   company admin approves (export.permission.widened); the requester never approves (lib/rules.ts approvalBlock, and the database's guard).
   Step-up setting (POST ws/export-settings/step-up, company admins; phase 3c-1): adding an export to the list applies at once
   (export.stepup.tightened); taking one off is a four-eyes request (export.stepup.relax) a different company admin approves
   (export.stepup.relaxed), through the same engine and the same Team & Rules › Export permissions page as a widening.

   Bulk actions (POST ws/bulk/<action>): each runs the single-record route for every selected record, with that route's own permission, SoD
   and frozen-population checks and its own audit entry, each record in its own unit of work: one refusal never stops the others, and the
   answer lists every record's outcome. A new bulk action is one line in BULK (WS4's "Request evidence": "POST ws/controls/:id/
   evidence-request", one request per control). */
import { csvCell } from "@/lib/format";
import { EXPORT_DATASETS, applyExportFilter, exportDataset, filterBlock, filterNames, filterText, type ExportFilter } from "@/lib/exportDatasets";
import {
  EXPORT_MAX_BYTES, EXPORT_MAX_ROWS, EXPORT_MODULES, EXPORT_MODULE_IDS, EXPORT_STEPUP_RELAX_KIND, EXPORT_TOO_LARGE, EXPORT_UNBLOCK_KIND, EXPORT_WIDEN_KIND, EXPORT_WIDEN_TTL_H, canExportModule,
  exportChange, exportFileName, exportListTooLongMsg, exportRoleChoices, exportRolesInput, exportRolesOf, exportTooManyBytesMsg, exportTooManyRowsMsg, rolesText, defaultExportRoles, leadMayReport, LEAD_REPORT_NOTE, type ExportSettings,
} from "@/lib/exportPolicy";
import { STEP_UP_ITEMS, STEP_UP_IDS, needsStepUp, stepUpChange, stepUpInput, stepUpLabels, stepUpListOf } from "@/lib/exportDatasets";
import { FILTER_SECRET_MSG, exportFilterKey, filterLooksSecret, findSecretCells, type ExportFlag } from "@/lib/exportFlags";
import { guardBody } from "../responseGuard";
import { logSecurityEvent } from "../errors";
import { reasonBlock } from "@/lib/rules";
import { scheduleHold } from "@/lib/reportPacks";
import type { Schedule } from "./reports";
import type { Ctx, Req, Res } from "../core";
import type { Deps } from "../types";
import type { ApprovalRow } from "../directory";
import { approvalsView, err, invalid, membersOf, modAllowed, ok, refuse, str, sweepApprovals, txt, wsRoute, type WsHelpers } from "./common";
import { auditorScope } from "./audits";
import { pendingOf, registerFourEyes } from "./foureyes";
import { EXPORT_SETTINGS as SETTINGS, exportCheck, exportLabelOf as labelOf, exportSettingsOf, leadReportOff, stepUpSettingsOf, writeExportSettings as writeSettings, writeStepUp } from "./exportSettings";
import { WS_LIST_LIMIT, type Actor, type WsTx } from "./store";
import { exportFlagRoutes, flagAdmins, flagCheck, flagsView } from "./exportFlags";
import { QUERY_DATASETS, exportViewOf, isQueryDataset, queryAll } from "./query";

/** An external auditor exports only while an engagement of theirs is live (the lists are limited to its scope). */
export async function auditorLive(t: WsTx): Promise<boolean> {
  const s = await auditorScope(t); if (!s) return true;
  return s.engagements.size > 0; // whatever it shares: each dataset still holds only the records they may read
}
const KINDS = [EXPORT_WIDEN_KIND, EXPORT_STEPUP_RELAX_KIND, EXPORT_UNBLOCK_KIND];
const adminOnly = (role: string) => (role === "admin" ? null : "Only a company admin can change who may export.");

/* A widening approved by a second company admin: the roles asked for are added to the module's list as it is now (a narrowing made since
   stays, except for the roles this request adds back). */
registerFourEyes(EXPORT_WIDEN_KIND, {
  mod: "team",
  async apply(_d, t, a: ApprovalRow, by) {
    const mod = String(a.payload.module ?? ""); if (!EXPORT_MODULE_IDS.includes(mod)) invalid("Unknown module.");
    const add = exportRolesInput(a.payload.added, mod) ?? [];
    const from = exportRolesOf(await exportSettingsOf(t), mod, t.actor.tier); const to = exportRolesOf({ [mod]: [...from, ...add] }, mod);
    await writeSettings(t, mod, to);
    await t.audit("export.permission.widened", `${labelOf(mod)}: ${rolesText(from)} → ${rolesText(to)}; requested by ${a.requestedByName}, approved by ${by} (${a.id})`, "Security", false,
      { record: { kind: SETTINGS.kind, id: mod }, changes: { roles: { from, to } } });
  },
});

/* Phase 3c-1: relaxing the step-up, approved by a second company admin: the exports asked for are taken off the list as it is then; the
   other exports keep the company's decision. */
const STEP_UP_ROW = "step-up";
registerFourEyes(EXPORT_STEPUP_RELAX_KIND, {
  mod: "team",
  async apply(_d, t, a: ApprovalRow, by) {
    const asked = Array.isArray(a.payload.removed) ? (a.payload.removed as unknown[]).filter((x): x is string => typeof x === "string" && STEP_UP_IDS.includes(x)) : [];
    const cur = await stepUpSettingsOf(t); const from = stepUpListOf(cur);
    const off = asked.filter((x) => from.includes(x));
    if (off.length) await writeStepUp(t, off, false);
    const to = stepUpListOf(await stepUpSettingsOf(t));
    await t.audit("export.stepup.relaxed", `No step-up for ${stepUpLabels(off)}; requested by ${a.requestedByName}, approved by ${by} (${a.id})`, "Security", false,
      { record: { kind: SETTINGS.kind, id: STEP_UP_ROW }, changes: { stepUp: { from, to } } });
  },
});

type H = (d: Deps, r: Req) => Promise<Res>;
/** Runs another route of the table for the same person and request (the list an export is built from, a bulk action's single-record route). */
async function runRoute(h: WsHelpers, r: Req, method: string, path: string, body: Record<string, unknown>, d: Deps, capped?: Set<string>): Promise<Res> {
  const found = h.route?.(method, path.split("/")); if (!found) return err(404, "Not found.");
  const [key, fn] = found as [string, H];
  const headers = { ...r.headers }; delete headers["x-record-version"]; // a record version names the bulk request's own path, never these
  return fn(d, { ...r, method, path: path.split("/"), body, headers, route: key, raw: undefined, capped }); // `capped`: an export's list reads (phase 3c-1c)
}
/** The columns whose header is credential material (the response guard's field rule): always left empty in a file. */
function credentialColumns(route: string, ds: { columns: { header: string }[] }): Set<string> {
  return new Set(ds.columns.filter((col) => guardBody(route, { [col.header]: "x" }).hits.length > 0).map((col) => col.header));
}

/** The bulk actions (decision D6): the module a person must open, and the single-record route each selected record goes through. */
export const BULK: Record<string, { mod: string; route: string; label: string; params: (b: Record<string, unknown>) => Record<string, unknown> }> = {
  "controls.owner": { mod: "controls", route: "POST ws/controls/:id/owner", label: "Controls: assign owner", params: (b) => ({ ownerId: str(b.ownerId, 100) }) },
  "evidence.reviewer": { mod: "evidence", route: "POST ws/evidence/:id/reviewer", label: "Evidence: assign reviewer", params: (b) => ({ reviewerId: str(b.reviewerId, 100) }) },
  "risks.owner": { mod: "risk", route: "POST ws/risks/:id/owner", label: "Risks: assign owner", params: (b) => ({ ownerId: str(b.ownerId, 100), reason: txt(b.reason, 300) }) },
  "issues.owner": { mod: "issues", route: "POST ws/issues/:id/owner", label: "Issues: assign owner", params: (b) => ({ ownerId: str(b.ownerId, 100) }) },
  /* WS4: one evidence request per selected control, each through the control's request route (the same checks and audit entry as one) */
  "controls.request-evidence": { mod: "controls", route: "POST ws/controls/:id/evidence-request", label: "Controls: request evidence",
    params: (b) => ({ assigneeId: str(b.assigneeId, 100), due: str(b.due, 10), instructions: txt(b.instructions, 2100), types: Array.isArray(b.types) ? b.types.slice(0, 20).map((x) => str(x, 10)) : [] }) },
};
export const BULK_MAX = 100;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,39}$/;
/** The selected record ids: 1 to BULK_MAX distinct ids of a safe shape. */
export function bulkIds(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length) invalid("Select at least one record.");
  const ids = [...new Set((v as unknown[]).map((x) => (typeof x === "string" ? x.trim() : "")))];
  if (ids.length > BULK_MAX) invalid(`Select at most ${BULK_MAX} records at a time.`);
  if (ids.some((x) => !ID_RE.test(x))) invalid("A selected record id is not valid.");
  return ids;
}
/** `outcome`: what the single-record route did when it was not the usual change ("joined ER-4": an external auditor joined an open request). */
export interface BulkResult { id: string; ok: boolean; status: number; error?: string; outcome?: string }

export function exportRoutes(h: WsHelpers) {
  const tx = <T,>(d: Deps, c: { actor: Actor }, w: (t: WsTx) => Promise<T>) => d.ws.tx(c.actor, d.now(), w);

  /** What this person may export (shows or hides the Export button; the export route decides again), and whether they can step up. */
  const access = wsRoute(h, null, async (d, _r, c) => {
    const { settings, stepUp, live } = await tx(d, c, async (t) => ({ settings: await exportSettingsOf(t), stepUp: await stepUpSettingsOf(t), live: await auditorLive(t) }));
    const datasets = Object.fromEntries(Object.keys(EXPORT_DATASETS).map((id) => { const ds = exportDataset(id)!; return [id, { allowed: live && canExportModule(settings, c.actor.role, ds.module, c.actor.tier), sensitive: needsStepUp(stepUp, id) }]; }));
    const totp = (await d.auth.listTotp(c.actor.id)).length > 0; const passkey = (await d.store.passkeysOf(c.actor.id)).length > 0;
    return ok({ datasets, stepUp: { totp, passkey } });
  });

  const exportRun = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; const ds = exportDataset(str(r.path[2], 40)); if (!ds) return err(404, "Not found.");
    if (!modAllowed(me.role, ds.module)) refuse("Not permitted.");
    const settings = await tx(d, c, (t) => exportSettingsOf(t));
    if (!canExportModule(settings, me.role, ds.module, me.tier)) return { status: 403, body: { error: `You don't have permission to export ${labelOf(ds.module)}. A company admin decides who may export (Team & Rules › Export permissions).` } };
    if (!(await tx(d, c, (t) => auditorLive(t)))) refuse("External auditors export only within a live engagement.");
    const bad = filterBlock(ds, r.body.filter); if (bad) invalid(bad);
    const filter = (r.body.filter ?? {}) as ExportFilter;
    if (filterLooksSecret(filter)) invalid(FILTER_SECRET_MSG); // a flag keeps the filters: never a secret among them
    // paging phase 2b: a list read a page at a time is exported with the table's own view; one the list would refuse is refused here (400),
    // before a step-up token is used
    const view = isQueryDataset(ds.id) ? exportViewOf(ds.id, filter) : null;
    const format = r.body.format === "json" ? "json" : "csv";
    const gate = await exportCheck(d, r, c, ds.module, ds.id); if ("refused" in gate) return gate.refused; // the company's step-up setting decides; the token is used once
    const sensitive = gate.stepUp;
    /** Paging phase 2b (owner decision 1 of phase 2): an export too large for one file is refused, never cut short, and the refusal audited
     *  in its own unit of work (the dataset, the counts and the filters' names; never a value) before the answer. */
    const tooLarge = async (why: string, error: string): Promise<Res> => {
      await tx(d, c, (t) => t.audit("data.export.refused", `${ds.label}: ${why}, ${format.toUpperCase()}; filters: ${filterNames(filter)}${sensitive ? "; step-up confirmed" : ""}; no file made`,
        sensitive ? "Security" : "Data", false, { record: null }));
      return { status: 400, body: { error, code: EXPORT_TOO_LARGE } };
    };
    let out: Record<string, unknown>[]; let total: number;
    if (view) {
      const all = await queryAll(d, me, ds.id, view, EXPORT_MAX_ROWS);
      if (!all.rows) return tooLarge(`${all.matched} of ${all.total} rows match, more than ${EXPORT_MAX_ROWS} rows`, exportTooManyRowsMsg(all.matched));
      out = ds.rows({ [QUERY_DATASETS[ds.id].key]: all.rows }); total = all.total; // the database applied the view: shaped as the list's rows, nothing filtered again
    } else {
      const capped = new Set<string>(); // phase 3c-1c: the kinds whose list reached the store's limit while the rows were read
      let rows: Record<string, unknown>[];
      if (ds.list) {
        const bodies: unknown[] = [];
        for (const path of [ds.list, ...(ds.also ?? [])]) {
          const res = await runRoute(h, r, "GET", path, {}, d, capped);
          if (res.status !== 200) return res; // the list's own refusal (role, scope) stands
          bodies.push(res.body);
        }
        rows = ds.rows(bodies[0], bodies.slice(1));
      } else rows = ds.rows(null);
      // a list behind the export held more than the store returns: refused (never a file without the rest; phase 3 reads these lists by page)
      if (capped.size) return tooLarge(`a list behind it holds more than ${WS_LIST_LIMIT} records (${[...capped].sort().join(", ")})`, exportListTooLongMsg(WS_LIST_LIMIT));
      out = applyExportFilter(ds, rows, filter, { mine: (x) => x.ownerId === me.id }); total = rows.length;
      if (out.length > EXPORT_MAX_ROWS) return tooLarge(`${out.length} of ${total} rows match, more than ${EXPORT_MAX_ROWS} rows`, exportTooManyRowsMsg(out.length));
    }
    // a credential-named column is always left empty (the response guard's field rule; not a flag)
    const cred = credentialColumns(r.route ?? "POST ws/exports/:dataset", ds);
    const cells = out.map((x) => Object.fromEntries(ds.columns.map((col) => [col.header, cred.has(col.header) ? "" : col.value(x) ?? ""])));
    const company = c.a.company?.ref ?? "company"; const at = d.now();
    const name = exportFileName(company, ds.id, at, format);
    const text = format === "json"
      ? JSON.stringify(cells, null, 2)
      : [ds.columns.map((col) => csvCell(col.header)).join(","), ...cells.map((x) => ds.columns.map((col) => csvCell(x[col.header])).join(","))].join("\r\n");
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > EXPORT_MAX_BYTES) return tooLarge(`${out.length} rows, ${bytes.length} bytes, more than ${EXPORT_MAX_BYTES} bytes`, exportTooManyBytesMsg(bytes.length));
    // phase 3c-1c (owner decision 1): a secret-looking value refuses the export (exportFlags.ts): the count and where, never the value
    const found = findSecretCells(ds.columns, out, cells);
    const admins = found.count ? await flagAdmins(d, me) : [];
    const done = await tx(d, c, async (t) => {
      let used: ExportFlag | null = null;
      if (found.count) { const f = await flagCheck(t, me, ds, filter, exportFilterKey(filter), found, admins, !!c.a.closing); if ("refused" in f) return f; used = f.used; }
      await t.audit("data.exported", `${ds.label}: ${out.length} of ${total} rows, ${format.toUpperCase()}; filters: ${filterText(filter)}; file ${name}${sensitive ? "; step-up confirmed" : ""}`
        + `${used ? `; ${found.count} secret-looking value${found.count === 1 ? "" : "s"} included as allowed once (${used.id})` : ""}`,
        sensitive || used ? "Security" : "Data", false, { record: null });
      return { used };
    });
    if ("refused" in done) {
      logSecurityEvent({ event: "export.secret.flagged", route: `${r.route ?? ""} ${ds.id}: ${found.locations.slice(0, 5).map((x) => `${x.column} in ${x.record}`).join(", ")}`.slice(0, 200), status: 403, ip: r.ip, userId: me.id }, d.now());
      return done.refused;
    }
    return { status: 200, bytes, headers: {
      "content-type": format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8", "content-length": String(bytes.length),
      "content-disposition": `attachment; filename="${name}"`, "x-content-type-options": "nosniff", "cache-control": "private, no-store", "cross-origin-resource-policy": "same-origin",
    } };
  });

  const settingsGet = wsRoute(h, null, async (d, _r, c) => {
    refuse(adminOnly(c.actor.role));
    const names = new Map((await membersOf(d, c.actor)).map((m) => [m.id, m.name])); // read before the unit of work (connGuard.ts)
    return ok(await tx(d, c, async (t) => {
      await sweepApprovals(t, KINDS);
      const s = await exportSettingsOf(t); const lead = leadMayReport(s, await leadReportOff(t), c.actor.tier); const su = await stepUpSettingsOf(t);
      return {
        modules: EXPORT_MODULES.map((m) => { const roles = exportRolesOf(s, m.id, c.actor.tier); return { id: m.id, label: m.label, roles, choices: exportRoleChoices(m.id), defaults: exportRolesOf({ [m.id]: [...defaultExportRoles(m.id, c.actor.tier)] }, m.id), ...(m.id === "audits" && lead && !roles.includes("auditor") ? { note: LEAD_REPORT_NOTE } : {}) }; }),
        stepUp: STEP_UP_ITEMS.map((x) => ({ id: x.id, label: x.label, module: x.module, moduleLabel: labelOf(x.module), on: needsStepUp(su, x.id), byDefault: x.byDefault })),
        requests: (await approvalsView(t, KINDS, names)).reverse(),
        ...(await flagsView(t, c.actor)), // phase 3c-1c: flagged exports and the blocks
      };
    }));
  });
  const settingsSet = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; refuse(adminOnly(me.role));
    const mod = str(r.body.module, 40); if (!EXPORT_MODULE_IDS.includes(mod)) invalid("Unknown module.");
    const want = exportRolesInput(r.body.roles, mod); if (!want) invalid("Choose the roles that may export.");
    const ms = await membersOf(d, me); const others = ms.filter((m) => m.role === "admin" && m.id !== me.id);
    return tx(d, c, async (t) => {
      await sweepApprovals(t, KINDS);
      const from = exportRolesOf(await exportSettingsOf(t), mod, t.actor.tier); const { added, removed } = exportChange(from, want!);
      if (!added.length && !removed.length) invalid("Nothing changed.");
      let now = from; let held: string[] = [];
      if (removed.length) { // narrowing: at once; the report schedules it holds are named (their person may no longer export the data)
        now = from.filter((x) => !removed.includes(x));
        const before = await exportSettingsOf(t); await writeSettings(t, mod, now, removed); const after = await exportSettingsOf(t);
        const heldBy = (x: Schedule, s: ExportSettings) => scheduleHold(x.name, ms.find((m) => m.id === x.byId) ?? null, x.by, s, t.actor.tier);
        held = (await t.list<Schedule>("report-schedule")).filter((x) => !heldBy(x.data, before) && heldBy(x.data, after)).map((x) => x.data.name);
        await t.audit("export.permission.narrowed", `${labelOf(mod)}: ${rolesText(from)} → ${rolesText(now)} by ${me.name}${held.length ? `; report schedules held: ${held.join(", ")}` : ""}`, "Security", false, { record: { kind: SETTINGS.kind, id: mod }, changes: { roles: { from, to: now } } });
      }
      if (!added.length) return ok({ roles: now, pending: null, held });
      // widening: a second company admin approves (never the requester)
      const reason = txt(r.body.reason, 300); const short = reasonBlock(reason); if (short) invalid(short);
      if (!others.length) invalid("No other company admin can approve this. Invite a second company admin first.");
      if ((await pendingOf(t, [EXPORT_WIDEN_KIND])).some((a) => a.subject === mod)) invalid(`A request to widen who may export ${labelOf(mod)} is already waiting.`);
      const a = await t.request({ kind: EXPORT_WIDEN_KIND, title: `Let ${rolesText(added)} export ${labelOf(mod)}`, subject: mod, payload: { module: mod, added, from: now, reason },
        needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: EXPORT_WIDEN_TTL_H * 3600_000 });
      return { status: 202, body: { roles: now, pending: a.id, held } };
    });
  });

  /** Phase 3c-1: which exports need a step-up. Stricter (adding exports) applies at once; relaxing (taking exports off) waits for a second
   *  company admin. Body: the whole list wanted (`datasets`), and a reason when relaxing. */
  const stepUpSet = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; refuse(adminOnly(me.role));
    const want = stepUpInput(r.body.datasets); if ("error" in want) invalid(want.error);
    const others = (await membersOf(d, me)).filter((m) => m.role === "admin" && m.id !== me.id);
    return tx(d, c, async (t) => {
      await sweepApprovals(t, KINDS);
      const from = stepUpListOf(await stepUpSettingsOf(t)); const { added, removed } = stepUpChange(from, (want as { list: string[] }).list);
      if (!added.length && !removed.length) invalid("Nothing changed.");
      if (removed.length) { // checked before anything is written, so a refused relaxing never half-applies
        const reason = txt(r.body.reason, 300); const short = reasonBlock(reason); if (short) invalid(short);
        if (!others.length) invalid("No other company admin can approve this. Invite a second company admin first.");
        if ((await pendingOf(t, [EXPORT_STEPUP_RELAX_KIND])).length) invalid("A request to take exports off the step-up list is already waiting.");
      }
      let now = from;
      if (added.length) { // stricter: at once
        await writeStepUp(t, added, true); now = stepUpListOf(await stepUpSettingsOf(t));
        await t.audit("export.stepup.tightened", `Step-up now needed for ${stepUpLabels(added)} by ${me.name}`, "Security", false, { record: { kind: SETTINGS.kind, id: STEP_UP_ROW }, changes: { stepUp: { from, to: now } } });
      }
      if (!removed.length) return ok({ stepUp: now, pending: null });
      // relaxing: a second company admin approves (never the requester)
      const reason = txt(r.body.reason, 300);
      const a = await t.request({ kind: EXPORT_STEPUP_RELAX_KIND, title: `No step-up for ${stepUpLabels(removed)}`.slice(0, 200), subject: STEP_UP_ROW, payload: { removed, from: now, reason },
        needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: EXPORT_WIDEN_TTL_H * 3600_000 });
      return { status: 202, body: { stepUp: now, pending: a.id } };
    });
  });

  /** A bulk action on the selected records: each through its single-record route (same checks, own audit entry), outcomes per record. */
  const bulk = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; const key = str(r.path[2], 40); const b = Object.hasOwn(BULK, key) ? BULK[key] : null; if (!b) return err(404, "Not found.");
    if (!modAllowed(me.role, b.mod)) refuse("Not permitted.");
    const ids = bulkIds(r.body.ids); const params = b.params(r.body);
    const results: BulkResult[] = [];
    for (const id of ids) {
      const res = await runRoute(h, r, "POST", b.route.replace(/^POST /, "").replace(":id", id), params, d);
      const e = res.body && typeof res.body === "object" && typeof (res.body as { error?: unknown }).error === "string" ? (res.body as { error: string }).error : undefined;
      const outcome = res.body && typeof res.body === "object" && typeof (res.body as { outcome?: unknown }).outcome === "string" ? String((res.body as { outcome: string }).outcome).slice(0, 80) : undefined;
      results.push(res.status < 300 ? { id, ok: true, status: res.status, ...(outcome ? { outcome } : {}) } : { id, ok: false, status: res.status, error: e ?? "Not done." });
    }
    const done = results.filter((x) => x.ok).length;
    await tx(d, c, (t) => t.audit("bulk.action.completed", `${b.label}: ${done} of ${ids.length} done${done < ids.length ? `; refused: ${results.filter((x) => !x.ok).map((x) => x.id).slice(0, 20).join(", ")}` : ""}`, "Data", false, { record: null }));
    return ok({ action: key, done, failed: ids.length - done, results });
  });

  return { "GET ws/exports/access": access, "POST ws/exports/:dataset": exportRun, "GET ws/export-settings": settingsGet, "POST ws/export-settings": settingsSet, "POST ws/export-settings/step-up": stepUpSet, "POST ws/bulk/:action": bulk, ...exportFlagRoutes(h) };
}
export type { Ctx };
