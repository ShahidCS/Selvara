/* Server-only. The checks a report passes before its file is given, the same as a table export's (exports.ts), in the same order: the export
   permission of every area whose records or named items it holds (lib/reportPacks.ts), a fresh confirmation when the company's step-up list holds
   one of those exports (exportSettings.ts), then, once the rows are read, the check for values that look like a secret (exportFlags.ts). The
   audit entry of the report names its data areas and the number of rows. Used by the report packs and their schedules (reports.ts), the board
   pack (insight.ts), the engagement report (audits.ts) and the documents of Controls and Frameworks (routes.ts). */
import { exportFilterKey, type ExportFlag } from "@/lib/exportFlags";
import { STEP_UP_FAILED_MSG, STEP_UP_NEEDED_MSG, STEP_UP_REQUIRED, exportPurpose, exportRolesOf, leadMayReport, type ExportSettings } from "@/lib/exportPolicy";
import { areasNeedStepUp, packAbout, packAreas, packBlock, packSecrets, type PackArea, type PackRow, type ReportPack } from "@/lib/reportPacks";
import type { ExportFilter } from "@/lib/exportDatasets";
import type { Ctx, Req, Res } from "../core";
import type { Deps } from "../types";
import { sha256Hex } from "../crypto";
import { logSecurityEvent } from "../errors";
import { consumeStepUp } from "../stepup";
import { flagAdmins, flagCheck } from "./exportFlags";
import { exportSettingsOf, leadReportOff, stepUpSettingsOf } from "./exportSettings";
import type { Actor, WsTx } from "./store";

type C = Ctx & { actor: Actor };
export interface PackPass { /** the areas it may name records of */ areas: PackArea[]; /** the areas left as totals (partial packs only) */ left: PackArea[]; stepUp: boolean; settings: ExportSettings }
/** The permission and the confirmation. `partial`: an area the person may not export is left out instead of refusing the pack (the board pack).
 *  `lead`: the engagement's lead auditor asks for its report (lib/exportPolicy.ts leadMayReport). A presented token is used up. */
export async function packCheck(d: Deps, r: Req, c: C, pack: ReportPack, opts: { partial?: boolean; lead?: boolean } = {}): Promise<{ refused: Res } | PackPass> {
  const me = c.actor; const tier = me.tier;
  const { settings, stepUp } = await d.ws.tx(me, d.now(), async (t) => {
    const stored = await exportSettingsOf(t); const lead = !!opts.lead && leadMayReport(stored, await leadReportOff(t), tier);
    return { settings: lead ? { ...stored, audits: [...exportRolesOf(stored, "audits", tier), "auditor"] } : stored, stepUp: await stepUpSettingsOf(t) };
  });
  const bad = opts.partial ? null : packBlock(pack, settings, me.role, tier); if (bad) return { refused: { status: 403, body: { error: bad } } };
  const { may, not } = packAreas(pack, settings, me.role, tier);
  const need = areasNeedStepUp(may, stepUp);
  if (need && !(await consumeStepUp(d, c, exportPurpose(pack.id), r.body.stepUp, sha256Hex))) {
    logSecurityEvent({ event: "export.step_up.required", route: r.route ?? "", status: 403, ip: r.ip, userId: me.id }, d.now());
    return { refused: { status: 403, body: { error: r.body.stepUp ? STEP_UP_FAILED_MSG : STEP_UP_NEEDED_MSG, code: STEP_UP_REQUIRED } } };
  }
  return { areas: may, left: not, stepUp: need, settings };
}

/** The last check, the audit entry and the answer, in one unit of work: refused (a flagged export, for a company admin's review) or `answer`.
 *  `record` writes the report's own audit entry from the text that describes its data; the category is Security after a confirmation or an
 *  "Allow once", else null (the report's own). `filter`: what makes this report "the same export" for an allowance (an engagement's id).
 *  `rest`: what the file holds outside the listed rows, always checked too (lib/reportPacks.ts packSecrets). An answer a company admin allowed once leaves as bytes,
 *  as a table export does (core.ts BYTES_ROUTES); any other passes the response guard, which would remove such a value. */
export async function packDone(d: Deps, r: Req, c: C, pack: ReportPack, pass: PackPass, answer: { rows: readonly PackRow[]; body: object; rest?: string; filter?: ExportFilter }, record: (t: WsTx, about: string, cat: string | null) => Promise<void>): Promise<Res> {
  const { rows, body, rest, filter = {} } = answer; const found = packSecrets(rows, { label: pack.label, rest });
  const admins = found.count ? await flagAdmins(d, c.actor) : []; // before the unit of work (connGuard.ts)
  const out = await d.ws.tx(c.actor, d.now(), async (t): Promise<{ refused: Res } | { used: ExportFlag | null }> => {
    let used: ExportFlag | null = null;
    if (found.count) { const f = await flagCheck(t, c.actor, pack, filter, exportFilterKey(filter), found, admins, !!c.a.closing); if ("refused" in f) return { refused: f.refused }; used = f.used; }
    await record(t, packAbout(rows.length, pass, used ? { count: found.count, id: used.id } : null), pass.stepUp || used ? "Security" : null); return { used };
  });
  if ("refused" in out) {
    logSecurityEvent({ event: "export.secret.flagged", route: `${r.route ?? ""} ${pack.id}: ${found.locations.slice(0, 5).map((x) => `${x.column} in ${x.record}`).join(", ")}`.slice(0, 200), status: 403, ip: r.ip, userId: c.actor.id }, d.now());
    return out.refused;
  }
  if (!out.used) return { status: 200, body };
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  return { status: 200, bytes, headers: { "content-type": "application/json; charset=utf-8", "content-length": String(bytes.length), "x-content-type-options": "nosniff", "cache-control": "private, no-store", "cross-origin-resource-policy": "same-origin" } };
}
