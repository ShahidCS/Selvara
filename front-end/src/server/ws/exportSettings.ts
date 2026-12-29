/* Server-only. WS3 (owner decision D8): the company's export permission per module, kept in its workspace records (kind export-settings, one
   record; no migration), and the gate every export passes: the permission, then, when the company's step-up setting says so, a fresh step-up
   for exactly this export (decision D10, server/stepup.ts). Used by the table exports (exports.ts) and the audit log's own exports (audits.ts).
   Phase 3c-1 (owner decision D1 of phase 3): the same record keeps which exports need a step-up (`stepUp`: export id → yes or no). The server
   decides from it on every export; an export without a decision, or a record that is missing or malformed, has the default
   (lib/exportDatasets.ts needsStepUp: deny by default).
   Phase 3c-1c: it also keeps the blocks on exports with secret-looking values (`flagBlocks`: company-wide and per person; server/ws/exportFlags.ts). */
import { STEP_UP_FAILED_MSG, STEP_UP_NEEDED_MSG, STEP_UP_REQUIRED, canExportModule, EXPORT_MODULES, exportPurpose, type ExportSettings } from "@/lib/exportPolicy";
import { needsStepUp, type StepUpSettings } from "@/lib/exportDatasets";
import { flagBlocksOf as flagBlocksOf_, type FlagBlocks } from "@/lib/exportFlags";
import type { Ctx, Req, Res } from "../core";
import type { Deps } from "../types";
import { consumeStepUp } from "../stepup";
import { sha256Hex } from "../crypto";
import { logSecurityEvent } from "../errors";
import type { Actor, WsTx } from "./store";

export const EXPORT_SETTINGS = { kind: "export-settings", id: "settings" } as const;
interface SettingsRec { modules: ExportSettings; stepUp?: StepUpSettings; /** phase 3c-1c: the blocks on exports with secret-looking values */ flagBlocks?: unknown; /** the company took External Auditor off the Audits list (lib/exportPolicy.ts leadMayReport) */ leadReportOff?: true }
async function rec(t: WsTx) { return t.get<SettingsRec>(EXPORT_SETTINGS.kind, EXPORT_SETTINGS.id); }
/** The company's export permissions (module → roles); absent modules have the default. */
export async function exportSettingsOf(t: WsTx): Promise<ExportSettings> { return (await rec(t))?.data.modules ?? {}; }
/** The company's step-up decisions (export id → whether it needs a step-up); absent exports have their default. */
export async function stepUpSettingsOf(t: WsTx): Promise<StepUpSettings> {
  const s = (await rec(t))?.data.stepUp; return s && typeof s === "object" && !Array.isArray(s) ? s : {};
}
async function write(t: WsTx, change: (cur: SettingsRec) => SettingsRec) {
  const r = await rec(t); const next = change({ modules: {}, ...(r?.data ?? {}) });
  if (r) await t.update(EXPORT_SETTINGS.kind, EXPORT_SETTINGS.id, next, r.version); else await t.insert(EXPORT_SETTINGS.kind, EXPORT_SETTINGS.id, next);
}
/** `removed`: the roles a narrowing took off. External Auditor taken off Audits is kept, so the lead auditor's report ends with it. */
export async function writeExportSettings(t: WsTx, mod: string, roles: string[], removed: readonly string[] = []) {
  await write(t, (cur) => ({ ...cur, modules: { ...(cur.modules ?? {}), [mod]: roles }, ...(mod === "audits" && removed.includes("auditor") ? { leadReportOff: true as const } : {}) }));
}
export async function leadReportOff(t: WsTx): Promise<boolean> { return (await rec(t))?.data.leadReportOff === true; }
/** Phase 3c-1c: the company's blocks on exports with secret-looking values (lib/exportFlags.ts); missing or malformed: no block. */
export async function flagBlocksOf(t: WsTx): Promise<FlagBlocks> { return flagBlocksOf_((await rec(t))?.data.flagBlocks); }
export async function writeFlagBlocks(t: WsTx, b: FlagBlocks) { await write(t, (cur) => ({ ...cur, flagBlocks: b })); }
/** Records the company's decision for these exports (true: a step-up is needed). Other exports keep theirs. */
export async function writeStepUp(t: WsTx, ids: string[], on: boolean) {
  await write(t, (cur) => ({ ...cur, stepUp: { ...(cur.stepUp ?? {}), ...Object.fromEntries(ids.map((id) => [id, on])) } }));
}
export const exportLabelOf = (mod: string) => EXPORT_MODULES.find((m) => m.id === mod)?.label ?? mod;
export const noExportPermission = (mod: string) => `You don't have permission to export ${exportLabelOf(mod)}. A company admin decides who may export (Team & Rules › Export permissions).`;

/** The export gate, with what it decided: refused (the answer to send: 403; with code STEP_UP_REQUIRED when only the step-up is missing), or
 *  allowed and whether a step-up was confirmed. `item` is the export (a dataset id, or "auditlog" for the audit log's own exports) whose
 *  step-up the company's setting decides, or null for documents that never need one. A presented token is used up. */
export async function exportCheck(d: Deps, r: Req, c: Ctx & { actor: Actor }, mod: string, item: string | null): Promise<{ refused: Res } | { stepUp: boolean }> {
  const { settings, stepUp } = await d.ws.tx(c.actor, d.now(), async (t) => ({ settings: await exportSettingsOf(t), stepUp: await stepUpSettingsOf(t) }));
  if (!canExportModule(settings, c.actor.role, mod, c.actor.tier)) return { refused: { status: 403, body: { error: noExportPermission(mod) } } };
  const need = item !== null && needsStepUp(stepUp, item);
  if (need && !(await consumeStepUp(d, c, exportPurpose(item!), r.body.stepUp, sha256Hex))) {
    logSecurityEvent({ event: "export.step_up.required", route: r.route ?? "", status: 403, ip: r.ip, userId: c.actor.id }, d.now());
    return { refused: { status: 403, body: { error: r.body.stepUp ? STEP_UP_FAILED_MSG : STEP_UP_NEEDED_MSG, code: STEP_UP_REQUIRED } } };
  }
  return { stepUp: need };
}
/** The export gate: null when this person may export now, else the answer to send (exportCheck). */
export async function exportGate(d: Deps, r: Req, c: Ctx & { actor: Actor }, mod: string, item: string | null): Promise<Res | null> {
  const out = await exportCheck(d, r, c, mod, item); return "refused" in out ? out.refused : null;
}
