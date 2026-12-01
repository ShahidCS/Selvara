/* Server-only. OpenDocument (.odt, .ods, .odp).
   - A ZIP whose first entry is a stored (uncompressed) file named "mimetype" holding exactly the type of its extension.
   - Refused as encrypted: encryption data in META-INF/manifest.xml, or encrypted ZIP entries.
   - Refused as active content: macro libraries (Basic/, Scripts/ directories, or manifest entries for them), scripts bound to events
     (script:event-listener, vnd.sun.star.script: links), DDE links, and embedded OLE objects (an entry that is itself a compound file).
   - ZIP bombs as for Office Open XML (zip.ts). */
import { isCfb } from "./cfb";
import { zipEntries, zipRead, zipText } from "./zip";
import { refuse, type CheckCtx, type Verdict } from "./types";

const MIME: Record<string, string> = { odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet", odp: "application/vnd.oasis.opendocument.presentation" };
const XML_PARTS = /^(content|styles|settings)\.xml$|^Object [^/]+\/(content|styles)\.xml$/;

export function checkOdf(ext: string, bytes: Uint8Array, ctx: CheckCtx): Verdict {
  const list = zipEntries(bytes);
  const first = list.reduce<(typeof list)[number] | undefined>((a, e) => (!a || e.local < a.local ? e : a), undefined);
  if (!first || first.local !== 0 || first.name !== "mimetype" || first.method !== 0) return refuse("mismatch", "no stored mimetype entry first");
  if (new TextDecoder().decode(zipRead(bytes, first, ctx.budget)) !== MIME[ext]) return refuse("mismatch", "mimetype does not match the extension");
  if (list.some((e) => e.encrypted)) return refuse("encrypted", "encrypted ZIP entries");
  const manifest = list.find((e) => e.name === "META-INF/manifest.xml");
  if (!manifest) return refuse("mismatch", "no manifest");
  const m = zipText(bytes, manifest, ctx.budget);
  if (/<manifest:encryption-data\b/i.test(m)) return refuse("encrypted", "manifest encryption data");
  if (/manifest:full-path\s*=\s*["'](Basic|Scripts)\//i.test(m)) return refuse("active-content", "macro library in the manifest");
  for (const e of list) {
    if (/^(Basic|Scripts)\//i.test(e.name)) return refuse("active-content", "macro library");
    if (e.name.endsWith("/") || e.name === "mimetype") continue;
    if (XML_PARTS.test(e.name)) {
      const xml = zipText(bytes, e, ctx.budget);
      if (/<script:event-listener\b|vnd\.sun\.star\.script:|<office:script\b/i.test(xml)) return refuse("active-content", "scripts bound to events");
      if (/<(text:dde-connection-decl|table:dde-link|office:dde-source)\b/i.test(xml)) return refuse("active-content", "DDE link");
    } else if (!/\.(xml|rdf|png|jpe?g|gif|svg|svm|wmf|emf)$/i.test(e.name) && isCfb(zipRead(bytes, e, ctx.budget).subarray(0, 8))) {
      return refuse("active-content", "embedded OLE object");
    }
  }
  return null;
}
