/* Server-only. WS3 (owner decisions D6, D8, D10): one controlled, audited, server-built export per table, the company's export permission per
   module, and the bulk actions on selected rows.

   Export (POST ws/exports/<dataset>): deny by default, in this order: the dataset is known (404); the person's role opens its module (403);
   the company's export permission for that module includes the role (403); an external auditor has a live engagement (403; the list itself is
   already limited to the engagement's scope); the filter only uses keys the dataset knows (400); a sensitive dataset (personal data) needs a
   step-up token issued to this session for exactly this export, used once (403, code STEP_UP_REQUIRED; server/stepup.ts). The rows come from
   the module's own list route, answered for this person (so an export never holds a row the list would not show them); the server applies
   the table's filter, builds the file (every cell through the shared csvCell formula guard), writes the audit entry (who, which dataset, the
   filters, the row count, the file name; the entry's time is the server's) and only then answers with the file.

   Export permission (GET/POST ws/export-settings, company admins): kept in the company's workspace records (kind export-settings), no
   migration. Narrowing applies at once (export.permission.narrowed); widening is a four-eyes request (export.permission.widen) a different
   company admin approves (export.permission.widened); the requester never approves (lib/rules.ts approvalBlock, and the database's guard).

   Bulk actions (POST ws/bulk/<action>): each runs the single-record route for every selected record, with that route's own permission, SoD
   and frozen-population checks and its own audit entry, each record in its own unit of work: one refusal never stops the others, and the
   answer lists every record's outcome. A new bulk action is one line in BULK (WS4's "Request evidence": "POST ws/controls/:id/
   evidence-request", one request per control). */
import { csvCell } from "@/lib/format";
import { EXPORT_DATASETS, applyExportFilter, exportDataset, filterBlock, filterText, type ExportFilter } from "@/lib/exportDatasets";
import {
  EXPORT_MODULES, EXPORT_MODULE_IDS, EXPORT_WIDEN_KIND, EXPORT_WIDEN_TTL_H, canExportModule, exportChange, exportFileName,
  exportPurpose, exportRoleChoices, exportRolesInput, exportRolesOf, rolesText, DEFAULT_EXPORT_ROLES,
} from "@/lib/exportPolicy";
import { reasonBlock } from "@/lib/rules";
import type { Ctx, Req, Res } from "../core";
import type { Deps } from "../types";
import type { ApprovalRow } from "../directory";
import { approvalsView, err, invalid, membersOf, modAllowed, ok, refuse, str, sweepApprovals, txt, wsRoute, type WsHelpers } from "./common";
import { auditorScope } from "./audits";
import { registerFourEyes } from "./foureyes";
import { EXPORT_SETTINGS as SETTINGS, exportGate, exportLabelOf as labelOf, exportSettingsOf, writeExportSettings as writeSettings } from "./exportSettings";
import type { Actor, WsTx } from "./store";

/** An external auditor exports only while an engagement of theirs is live (the lists are limited to its scope). */
async function auditorLive(t: WsTx): Promise<boolean> {
  const s = await auditorScope(t); if (!s) return true;
  return s.frameworks.size + s.controls.size + s.evidence.size + s.policies.size > 0;
}
const adminOnly = (role: string) => (role === "admin" ? null : "Only a company admin can change who may export.");

/* A widening approved by a second company admin: the roles asked for are added to the module's list as it is now (a narrowing made since
   stays, except for the roles this request adds back). */
registerFourEyes(EXPORT_WIDEN_KIND, {
  mod: "team",
  async apply(_d, t, a: ApprovalRow, by) {
    const mod = String(a.payload.module ?? ""); if (!EXPORT_MODULE_IDS.includes(mod)) invalid("Unknown module.");
    const add = exportRolesInput(a.payload.added, mod) ?? [];
    const from = exportRolesOf(await exportSettingsOf(t), mod); const to = exportRolesOf({ [mod]: [...from, ...add] }, mod);
    await writeSettings(t, mod, to);
    await t.audit("export.permission.widened", `${labelOf(mod)}: ${rolesText(from)} → ${rolesText(to)}; requested by ${a.requestedByName}, approved by ${by} (${a.id})`, "Security", false,
      { record: { kind: SETTINGS.kind, id: mod }, changes: { roles: { from, to } } });
  },
});

type H = (d: Deps, r: Req) => Promise<Res>;
/** Runs another route of the table for the same person and request (the list an export is built from, a bulk action's single-record route). */
async function runRoute(h: WsHelpers, r: Req, method: string, path: string, body: Record<string, unknown>, d: Deps): Promise<Res> {
  const found = h.route?.(method, path.split("/")); if (!found) return err(404, "Not found.");
  const [key, fn] = found as [string, H];
  const headers = { ...r.headers }; delete headers["x-record-version"]; // a record version names the bulk request's own path, never these
  return fn(d, { ...r, method, path: path.split("/"), body, headers, route: key, raw: undefined });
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
    const { settings, live } = await tx(d, c, async (t) => ({ settings: await exportSettingsOf(t), live: await auditorLive(t) }));
    const datasets = Object.fromEntries(Object.keys(EXPORT_DATASETS).map((id) => { const ds = exportDataset(id)!; return [id, { allowed: live && canExportModule(settings, c.actor.role, ds.module), sensitive: ds.sensitive }]; }));
    const totp = (await d.auth.listTotp(c.actor.id)).length > 0; const passkey = (await d.store.passkeysOf(c.actor.id)).length > 0;
    return ok({ datasets, stepUp: { totp, passkey } });
  });

  const exportRun = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; const ds = exportDataset(str(r.path[2], 40)); if (!ds) return err(404, "Not found.");
    if (!modAllowed(me.role, ds.module)) refuse("Not permitted.");
    const settings = await tx(d, c, (t) => exportSettingsOf(t));
    if (!canExportModule(settings, me.role, ds.module)) return { status: 403, body: { error: `You don't have permission to export ${labelOf(ds.module)}. A company admin decides who may export (Team & Rules › Export permissions).` } };
    if (!(await tx(d, c, (t) => auditorLive(t)))) refuse("External auditors export only within a live engagement.");
    const bad = filterBlock(ds, r.body.filter); if (bad) invalid(bad);
    const filter = (r.body.filter ?? {}) as ExportFilter;
    const format = r.body.format === "json" ? "json" : "csv";
    const gate = await exportGate(d, r, c, ds.module, ds.sensitive ? exportPurpose(ds.id) : null); if (gate) return gate; // the step-up, used once
    let rows: Record<string, unknown>[];
    if (ds.list) {
      const res = await runRoute(h, r, "GET", ds.list, {}, d);
      if (res.status !== 200) return res; // the list's own refusal (role, scope) stands
      rows = ds.rows(res.body);
    } else rows = ds.rows(null);
    const out = applyExportFilter(ds, rows, filter, { mine: (x) => x.ownerId === me.id });
    const company = c.a.company?.ref ?? "company"; const at = d.now();
    const name = exportFileName(company, ds.id, at, format);
    const text = format === "json"
      ? JSON.stringify(out.map((x) => Object.fromEntries(ds.columns.map((col) => [col.header, col.value(x) ?? ""]))), null, 2)
      : [ds.columns.map((col) => csvCell(col.header)).join(","), ...out.map((x) => ds.columns.map((col) => csvCell(col.value(x))).join(","))].join("\r\n");
    await tx(d, c, (t) => t.audit("data.exported", `${ds.label}: ${out.length} of ${rows.length} rows, ${format.toUpperCase()}; filters: ${filterText(filter)}; file ${name}${ds.sensitive ? "; step-up confirmed" : ""}`,
      ds.sensitive ? "Security" : "Data", false, { record: null }));
    const bytes = new TextEncoder().encode(text);
    return { status: 200, bytes, headers: {
      "content-type": format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8", "content-length": String(bytes.length),
      "content-disposition": `attachment; filename="${name}"`, "x-content-type-options": "nosniff", "cache-control": "private, no-store", "cross-origin-resource-policy": "same-origin",
    } };
  });

  const settingsGet = wsRoute(h, null, async (d, _r, c) => {
    refuse(adminOnly(c.actor.role));
    return ok(await tx(d, c, async (t) => {
      await sweepApprovals(t, [EXPORT_WIDEN_KIND]);
      const s = await exportSettingsOf(t); const names = new Map((await membersOf(d, c.actor)).map((m) => [m.id, m.name]));
      return {
        modules: EXPORT_MODULES.map((m) => ({ id: m.id, label: m.label, roles: exportRolesOf(s, m.id), choices: exportRoleChoices(m.id), defaults: exportRolesOf({ [m.id]: [...DEFAULT_EXPORT_ROLES] }, m.id) })),
        requests: (await approvalsView(t, [EXPORT_WIDEN_KIND], names)).reverse(),
      };
    }));
  });
  const settingsSet = wsRoute(h, null, async (d, r, c) => {
    const me = c.actor; refuse(adminOnly(me.role));
    const mod = str(r.body.module, 40); if (!EXPORT_MODULE_IDS.includes(mod)) invalid("Unknown module.");
    const want = exportRolesInput(r.body.roles, mod); if (!want) invalid("Choose the roles that may export.");
    const others = (await membersOf(d, me)).filter((m) => m.role === "admin" && m.id !== me.id);
    return tx(d, c, async (t) => {
      await sweepApprovals(t, [EXPORT_WIDEN_KIND]);
      const from = exportRolesOf(await exportSettingsOf(t), mod); const { added, removed } = exportChange(from, want!);
      if (!added.length && !removed.length) invalid("Nothing changed.");
      let now = from;
      if (removed.length) { // narrowing: at once
        now = from.filter((x) => !removed.includes(x)); await writeSettings(t, mod, now);
        await t.audit("export.permission.narrowed", `${labelOf(mod)}: ${rolesText(from)} → ${rolesText(now)} by ${me.name}`, "Security", false, { record: { kind: SETTINGS.kind, id: mod }, changes: { roles: { from, to: now } } });
      }
      if (!added.length) return ok({ roles: now, pending: null });
      // widening: a second company admin approves (never the requester)
      const reason = txt(r.body.reason, 300); const short = reasonBlock(reason); if (short) invalid(short);
      if (!others.length) invalid("No other company admin can approve this. Invite a second company admin first.");
      if ((await t.approvals([EXPORT_WIDEN_KIND])).some((a) => a.status === "Pending" && a.expiresAt > t.now && a.subject === mod)) invalid(`A request to widen who may export ${labelOf(mod)} is already waiting.`);
      const a = await t.request({ kind: EXPORT_WIDEN_KIND, title: `Let ${rolesText(added)} export ${labelOf(mod)}`, subject: mod, payload: { module: mod, added, from: now, reason },
        needs: 1, approverRoles: ["admin"], forbid: [], ttlMs: EXPORT_WIDEN_TTL_H * 3600_000 });
      return { status: 202, body: { roles: now, pending: a.id } };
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

  return { "GET ws/exports/access": access, "POST ws/exports/:dataset": exportRun, "GET ws/export-settings": settingsGet, "POST ws/export-settings": settingsSet, "POST ws/bulk/:action": bulk };
}
export type { Ctx };
