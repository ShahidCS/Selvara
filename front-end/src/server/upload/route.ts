/* Server-only. What every upload route does with the check (validate.ts): reads the company's size limit, runs the check (and the scanner),
   and on a refusal records it in the company's audit log (file.refused: who, the file name, the surface and the reason code; its own
   transaction, so the refusal does not roll it back) and answers 422, which the request handler also logs as a security event
   (upload.refused, core.ts). Nothing is stored for a refused file.

   The company's limit (D3): 4 MB unless a company admin lowered it (1 to 4 MB, whole megabytes), kept as the workspace record
   upload-settings/settings (no migration). Changing it is audited with the value before and after (uploads.limit.changed). */
import { SURFACE_LABEL, UPLOAD_MAX_MB, uploadLimitBytes, validLimitMb, type UploadSurface } from "@/lib/uploadPolicy";
import { logSecurityEvent } from "../errors";
import { effectiveAll, settingOf } from "@/lib/governance";
import type { Req } from "../core";
import type { Deps } from "../types";
import { WsRefused, type Actor, type WsTx } from "../ws/store";
import { checkUpload, type Accepted } from "./validate";

const KIND = "upload-settings", ID = "settings";
export interface UploadSettings { maxMb: number; changedBy?: string; changedAt?: number }

/** The company's upload limit in whole megabytes (4 unless lowered). */
export async function uploadLimitMb(t: WsTx): Promise<number> { return validLimitMb((await t.get<UploadSettings>(KIND, ID))?.data.maxMb); }
/** Sets it (a company admin only; the caller checks the role), audited with before and after. Returns the value before. */
export async function setUploadLimitMb(t: WsTx, mb: number): Promise<number> {
  const rec = await t.get<UploadSettings>(KIND, ID); const before = validLimitMb(rec?.data.maxMb);
  if (before === mb) return before;
  const data: UploadSettings = { maxMb: mb, changedBy: t.actor.name, changedAt: t.now };
  if (rec) await t.update(KIND, ID, data, rec.version); else await t.insert(KIND, ID, data);
  await t.audit("uploads.limit.changed", `${before} MB → ${mb} MB${mb === UPLOAD_MAX_MB ? " (the maximum)" : ""}`, "Security");
  return before;
}

/** Phase 4b: the surfaces where files come from people outside the company (the vendor portal). */
export const OUTSIDE_SURFACES: readonly UploadSurface[] = ["vendor-portal"];
export const NOT_SCANNED = "Files cannot be accepted at the moment. Describe the evidence in the comment instead: your customer sees that no file is attached.";
/** Whether files from outside the company can be accepted now: with a scanner, or when the company accepts them unscanned
 *  (upload.outsideUnscanned, Standard plan only). Read before the unit of work (connGuard.ts); a failed read is an error, never an
 *  answer: "no" would let a comment stand in for a file. */
export async function outsideFilesAccepted(d: Deps, tenantId: string): Promise<boolean> {
  if (d.scanner) return true;
  const g = await d.dir.governanceOf(tenantId, "");
  return settingOf<string>(effectiveAll(g.platform, g.company), "upload.outsideUnscanned") === "accept";
}
/** Checks the request's file for `surface`, or throws the refusal (audited, 422). */
export async function acceptUpload(d: Deps, actor: Actor, r: Req, surface: UploadSurface, where = ""): Promise<Accepted> {
  const mb = await d.ws.tx(actor, d.now(), (t) => uploadLimitMb(t));
  const scanner = d.scanner ?? null;
  if (!scanner && OUTSIDE_SURFACES.includes(surface)) {
    // phase 4b (review section 1.1 item 11): a file from outside the company goes live only once scanned, unless the company accepts the
    // risk
    if (!(await outsideFilesAccepted(d, actor.tenantId).catch(() => false))) { // a file is refused when the choice cannot be read
      logSecurityEvent({ event: "upload.scan.required", ip: r.ip, route: r.route, ...(actor.id ? { userId: actor.id } : {}) }, d.now());
      await d.ws.tx(actor, d.now(), (t) => t.audit("file.refused", `${SURFACE_LABEL[surface]}${where ? ` ${where}` : ""}: no malware scanner is set up, and the company requires one for files from outside`.slice(0, 600), "Security"));
      throw new WsRefused(NOT_SCANNED, 422);
    }
  }
  if (!scanner) logSecurityEvent({ event: "upload.scan.skipped", ip: r.ip, route: r.route, ...(actor.id ? { userId: actor.id } : {}) }, d.now());
  const res = await checkUpload({ name: r.body.name, bytes: r.raw ?? new Uint8Array(), surface, maxBytes: uploadLimitBytes(mb) }, scanner, d.now());
  if (!("code" in res)) return res;
  const name = res.name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "?") || "file"; // the audit log shows the name, never as controls
  await d.ws.tx(actor, d.now(), (t) => t.audit("file.refused", `${SURFACE_LABEL[surface]}${where ? ` ${where}` : ""}: ${name}: ${res.code} (${res.detail})`.slice(0, 600), "Security"));
  throw new WsRefused(res.message, 422);
}
