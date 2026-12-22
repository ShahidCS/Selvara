/* WS5: the one hint shown next to every upload control (evidence, knowledge base, Trust Center documents, vendor portal files, vendor logo):
   the types that surface accepts and the size limit, from the same lists the server enforces (lib/uploadPolicy.ts). The limit is the
   company's own (an admin may lower it below 4 MB in Team & Rules, Uploads), as the server last sent it. The browser's checks are a
   convenience; the server checks every file again, content included. */
import { useSyncExternalStore } from "react";
import { UPLOAD_MAX_BYTES, acceptFor, precheckUpload, sizeText, typesText, type UploadSurface } from "@/lib/uploadPolicy";
import { wsMeta } from "@/services/ws";

/** The company's upload limit in bytes (4 MB until the server says otherwise). */
export function useUploadLimit(): number {
  return useSyncExternalStore(wsMeta.subscribe, () => wsMeta.get().uploadMax || UPLOAD_MAX_BYTES, () => UPLOAD_MAX_BYTES);
}
/** Props for a file input on a surface: `accept` with the surface's types. */
export const uploadAccept = (surface: UploadSurface) => ({ accept: acceptFor(surface) });
/** The message the server would give for this file's name, type or size, or null (a convenience; the server decides). */
export const uploadProblem = (file: { name: string; size: number }, surface: UploadSurface, maxBytes: number) => precheckUpload(file, surface, maxBytes);

export function UploadHint({ surface, maxBytes, id, note, compact }: { surface: UploadSurface; maxBytes?: number; id?: string; note?: string; compact?: boolean }) {
  const limit = useUploadLimit(); const max = maxBytes ?? limit;
  return (
    <span id={id} className={compact ? "upload-hint" : "field help upload-hint"} data-testid="upload-hint" style={compact ? { fontSize: "var(--type-caption-size)", color: "var(--muted)" } : { display: "block" }}>
      Allowed: {typesText(surface)}; up to {sizeText(max)}.{note ? ` ${note}` : ""}
    </span>
  );
}
