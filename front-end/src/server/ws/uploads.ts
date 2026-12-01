/* Server-only. WS5 (owner's decision D3): the company's upload size limit. 4 MB is the platform's maximum (Vercel caps a request at 4.5 MB);
   a company admin may lower it to 1, 2 or 3 MB, never raise it above 4. Kept in the company's workspace records (server/upload/route.ts), so
   no migration; every change is audited with the value before and after. Every member who can upload is told the limit with the module's
   data (uploadMax); this route is the Team & Rules setting (company admins only). */
import { UPLOAD_MAX_MB, UPLOAD_MIN_MB, uploadLimitBytes } from "@/lib/uploadPolicy";
import { setUploadLimitMb, uploadLimitMb } from "../upload/route";
import { invalid, ok, refuse, wsRoute, type WsHelpers } from "./common";

const adminOnly = (role: string) => (role === "admin" ? null : "Only a company admin can change the upload limit.");
export function uploadSettingsRoutes(h: WsHelpers) {
  const get = wsRoute(h, null, async (d, _r, c) => {
    refuse(adminOnly(c.actor.role));
    const mb = await d.ws.tx(c.actor, d.now(), (t) => uploadLimitMb(t));
    return ok({ maxMb: mb, maxBytes: uploadLimitBytes(mb), min: UPLOAD_MIN_MB, max: UPLOAD_MAX_MB, scanner: d.scannerState ?? (d.scanner ? "configured" : "not configured") });
  });
  const set = wsRoute(h, null, async (d, r, c) => {
    refuse(adminOnly(c.actor.role));
    const mb = r.body.maxMb;
    if (!Number.isInteger(mb) || (mb as number) < UPLOAD_MIN_MB || (mb as number) > UPLOAD_MAX_MB) invalid(`Choose a whole number of megabytes from ${UPLOAD_MIN_MB} to ${UPLOAD_MAX_MB}.`);
    const before = await d.ws.tx(c.actor, d.now(), (t) => setUploadLimitMb(t, mb as number));
    return ok({ maxMb: mb, before });
  });
  return { "GET ws/upload-settings": get, "POST ws/upload-settings": set };
}
