/* Server-only. GET /api/files/<surface>/<record>/<file>/<as>: one authorised file endpoint for every member surface (WS2, phase 1b).
   surface: evidence | kb | trust | vendor-q | evidence-request (WS4); as: view | download | preview (server/files/serve.ts). Deny by default, in this order:
   1. a member session of a company (wsRoute; platform staff never), and an unknown surface or answer kind is "not found";
   2. the module of the parent record (lib/fileAccess.ts uses the same table as the browser, data/roles.json);
   3. the role's right to view or to download on that surface (lib/fileAccess.ts fileUseBlock: View and Download are separate rules), or the
      right to view a duty adds (viewsByDuty: an Internal Auditor, evidence only, stamped with their name);
   4. the surface's own record-level checks, the same as reading the record (each module's FileSurfaceDef: an auditor's engagement scope,
      the Trust Center's published sections, grants and NDA, ...), where the existing routes hide existence with 404 they still do;
   5. then the file is read, checked against its SHA-256, served and audited in the same unit of work.
   The public Trust Center and the vendor contact use the same serving code from their own sessions (server/trustpublic.ts,
   server/vendorportal.ts). */
import { DUTY_VIEW_ONLY, FILE_AS, fileUseBlock, useOf, viewsByDuty, WS_FILE_SURFACES, type FileAs, type FileSurface } from "@/lib/fileAccess";
import type { Deps } from "../types";
import { err, modAllowed, refuse, str, wsRoute, type WsHelpers } from "../ws/common";
import type { Actor, WsTx } from "../ws/store";
import { serveFile, type ServedFile } from "./serve";
import { evidenceFiles } from "../ws/evidence";
import { kbFiles } from "../ws/questionnaires";
import { trustFiles } from "../ws/trust";
import { vendorQFiles } from "../ws/vendors";
import { evidenceRequestFiles } from "../ws/evidenceRequests";

/** A member surface: the module its records belong to, an optional check before the unit of work (a closing company's Trust Center), and
 *  how a file is found with the same checks as reading its record (throws WsRefused: 404 hides, 403 refuses, 400 explains). */
export interface FileSurfaceDef {
  /** the module of the parent record, or several (any one of them suffices: an auditor's evidence requests are under Evidence) */
  mod: string | readonly string[];
  before?: (d: Deps, a: Actor, closing: boolean) => Promise<void>;
  find: (t: WsTx, a: Actor, recordId: string, fileId: string, d: Deps) => Promise<ServedFile>;
}
const SURFACES: Partial<Record<FileSurface, FileSurfaceDef>> = { evidence: evidenceFiles, kb: kbFiles, trust: trustFiles, "vendor-q": vendorQFiles, "evidence-request": evidenceRequestFiles };

export function fileRoutes(h: WsHelpers) {
  const get = wsRoute(h, null, async (d, r, c) => {
    const surface = r.path[1] as FileSurface; const as = r.path[4] as FileAs;
    const def = WS_FILE_SURFACES.includes(surface) ? SURFACES[surface] : undefined;
    if (!def || !FILE_AS.includes(as)) return err(404, "Not found.");
    const byDuty = viewsByDuty(surface, c.actor.role, c.actor.duties ?? []); // an Internal Auditor: view only
    if (byDuty) refuse(useOf(as) === "view" ? null : DUTY_VIEW_ONLY);
    else {
      if (!(typeof def.mod === "string" ? [def.mod] : def.mod).some((m) => modAllowed(c.actor.role, m))) return err(403, "Not permitted.");
      refuse(fileUseBlock(surface, c.actor.role, useOf(as)));
    }
    await def.before?.(d, c.actor, !!c.a.closing);
    const recordId = str(r.path[2], 40); const fileId = str(r.path[3], 64);
    // phase 3b (review section 13.6): an External Auditor's evidence is stamped for them and this download, and so is what an Internal Auditor views
    const audit = byDuty ? { for: { name: c.p.person, email: c.p.email, org: c.a.company!.name }, viewOnly: true, previewed: true }
      : c.actor.role === "auditor" && (surface === "evidence" || surface === "evidence-request") ? { for: { name: c.p.person, email: c.p.email, org: c.p.email.split("@")[1] ?? "" } } : undefined;
    return d.ws.tx(c.actor, d.now(), async (t) => { const f = await def.find(t, c.actor, recordId, fileId, d); return serveFile(d, r, t, audit && !f.stamp ? { ...f, stamp: audit } : f, as); });
  });
  return { "GET files/:surface/:record/:file/:as": get };
}
