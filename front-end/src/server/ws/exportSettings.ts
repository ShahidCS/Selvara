/* Server-only. WS3 (owner decision D8): the company's export permission per module, kept in its workspace records (kind export-settings, one
   record; no migration), and the gate every export passes: the permission, then for personal data a fresh step-up for exactly this export
   (decision D10, server/stepup.ts). Used by the table exports (exports.ts) and the audit log's own exports (audits.ts). */
import { STEP_UP_FAILED_MSG, STEP_UP_NEEDED_MSG, STEP_UP_REQUIRED, canExportModule, EXPORT_MODULES, type ExportSettings } from "@/lib/exportPolicy";
import type { Ctx, Req, Res } from "../core";
import type { Deps } from "../types";
import { consumeStepUp } from "../stepup";
import { sha256Hex } from "../crypto";
import { logSecurityEvent } from "../errors";
import type { Actor, WsTx } from "./store";

export const EXPORT_SETTINGS = { kind: "export-settings", id: "settings" } as const;
interface SettingsRec { modules: ExportSettings }
/** The company's export permissions (module → roles); absent modules have the default. */
export async function exportSettingsOf(t: WsTx): Promise<ExportSettings> { return (await t.get<SettingsRec>(EXPORT_SETTINGS.kind, EXPORT_SETTINGS.id))?.data.modules ?? {}; }
export async function writeExportSettings(t: WsTx, mod: string, roles: string[]) {
  const rec = await t.get<SettingsRec>(EXPORT_SETTINGS.kind, EXPORT_SETTINGS.id);
  const next: SettingsRec = { modules: { ...(rec?.data.modules ?? {}), [mod]: roles } };
  if (rec) await t.update(EXPORT_SETTINGS.kind, EXPORT_SETTINGS.id, next, rec.version); else await t.insert(EXPORT_SETTINGS.kind, EXPORT_SETTINGS.id, next);
}
export const exportLabelOf = (mod: string) => EXPORT_MODULES.find((m) => m.id === mod)?.label ?? mod;
export const noExportPermission = (mod: string) => `You don't have permission to export ${exportLabelOf(mod)}. A company admin decides who may export (Team & Rules › Export permissions).`;

/** The export gate: null when this person may export `mod` now, else the answer to send (403; with code STEP_UP_REQUIRED when only the
 *  step-up is missing). `purpose` is the step-up's action for a sensitive export, or null when none is needed. The token is used up. */
export async function exportGate(d: Deps, r: Req, c: Ctx & { actor: Actor }, mod: string, purpose: string | null): Promise<Res | null> {
  const settings = await d.ws.tx(c.actor, d.now(), (t) => exportSettingsOf(t));
  if (!canExportModule(settings, c.actor.role, mod)) return { status: 403, body: { error: noExportPermission(mod) } };
  if (purpose && !(await consumeStepUp(d, c, purpose, r.body.stepUp, sha256Hex))) {
    logSecurityEvent({ event: "export.step_up.required", route: r.route ?? "", status: 403, ip: r.ip, userId: c.actor.id }, d.now());
    return { status: 403, body: { error: r.body.stepUp ? STEP_UP_FAILED_MSG : STEP_UP_NEEDED_MSG, code: STEP_UP_REQUIRED } };
  }
  return null;
}
