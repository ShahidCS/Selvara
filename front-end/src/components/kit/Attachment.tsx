/* One attachment, the same everywhere (WS2, phase 1b): evidence, the knowledge base, Trust Center documents (administration, members, the
   public page), vendor questionnaire files (the company and the vendor contact). View opens the viewer (AttachmentViewer, in the app's
   modal); Download fetches the file from the server and saves it. Which buttons show follows what the server reported for that file
   (`can`), a hint only: the server checks again, and audits, each time it serves the file. Anything else a surface offers (Remove,
   Replace file) is passed in `extra` and shown after them.
   - `Attachment`: a card (type badge from the extension, name, meta line, status, actions) for grids of files.
   - `AttachmentActions`: only the buttons, for a table row or a line of text. */
import type { ReactNode } from "react";
import { Icon } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { extOfName, type FileCan } from "@/lib/fileAccess";
import { ApiError } from "@/services/http";
import { downloadFile, saveBlob } from "@/services/files";
import { AttachmentViewer, DEMO_NO_BYTES } from "./AttachmentViewer";

export interface AttachmentRef {
  /** The file's own name (shown, and used for the download). */
  name: string;
  /** The file's type as an extension ("pdf"), when `name` is a title that does not carry it. */
  type?: string;
  /** The server path of the file without the answer kind (services/files.ts memberFile, publicTrustFile, vendorPortalFile); absent in the
   *  demonstration. */
  base?: string;
  /** What the server says this person may do with the file (a hint; the server decides). Absent: both, as far as the browser knows. */
  can?: FileCan;
  /** The session that opens the file has ended (the public Trust Center): called instead of showing the refusal. */
  onEnded?: () => void;
  /** Demonstration only: the bytes of a file chosen in this browser tab (never uploaded anywhere). */
  local?: Blob | null;
  /** Demonstration only: records a view or download of `local` bytes in the demonstration's audit log (the server audits its own). */
  onLocal?: (as: "view" | "download") => void;
}
/** The name a file is opened and saved under: its own, or its title with the type it has. */
export const fileName = (f: Pick<AttachmentRef, "name" | "type">) => (f.type && extOfName(f.name) !== f.type ? `${f.name}.${f.type}` : f.name);
/** The server answered that the person's session has ended. */
export const sessionEnded = (e: unknown) => e instanceof ApiError && e.status === 401;
const failText = (e: unknown) => (e instanceof ApiError && e.status > 0 && e.status < 500 ? e.message : "The file could not be downloaded. Check your connection and try again.");

/** View and Download for one file, wired to the viewer and the download; `label` names the file in the buttons' accessible names. */
export function useAttachment(file: AttachmentRef) {
  const L = useLayer();
  const canView = file.can?.view !== false; const canDownload = file.can?.download !== false && !!(file.base || file.local);
  const download = async () => {
    try {
      if (file.local) { saveBlob(file.local, fileName(file)); file.onLocal?.("download"); }
      else if (file.base) { await downloadFile(file.base, fileName(file)); L.toast(`${file.name} downloaded`, "ok"); }
      else L.toast(DEMO_NO_BYTES, "info");
    } catch (e) { if (file.onEnded && sessionEnded(e)) file.onEnded(); else L.toast(failText(e), "bad"); }
  };
  const view = () => {
    const shown = file.onEnded ? { ...file, onEnded: () => { L.closeLayer(); file.onEnded!(); } } : file;
    L.openModal(file.name, () => <AttachmentViewer file={shown} download={canDownload ? download : undefined} />, undefined, { wide: true });
  };
  return { canView, canDownload, view, download };
}

export function AttachmentActions({ file, extra, compact, expand }: { file: AttachmentRef; extra?: ReactNode; compact?: boolean; /** Icons whose label opens out on hover and focus (and always shows on a touch screen). */ expand?: boolean }) {
  const a = useAttachment(file);
  const demoOnly = !file.base && !file.local;
  return (
    <span className="att-acts">
      {a.canView ? <button type="button" className={expand ? "btn btn-secondary sm ix" : "btn btn-ghost sm"} aria-label={`View ${file.name}`} onClick={a.view}><Icon name="eye" />{expand ? <span className="ix-l">View</span> : compact ? null : "View"}</button> : null}
      {file.can?.download !== false ? <button type="button" className={expand ? "btn btn-secondary sm ix" : "btn btn-ghost sm"} aria-label={`Download ${file.name}`} disabled={demoOnly} title={demoOnly ? "Downloading needs the production server" : undefined} onClick={a.download}><Icon name="download" />{expand ? <span className="ix-l">Download</span> : compact ? null : "Download"}</button> : null}
      {extra}
    </span>
  );
}

/** A file as a card: its type, name, meta line and status, with View, Download and the surface's own actions. */
export function Attachment({ file, meta, status, extra }: { file: AttachmentRef; meta?: ReactNode; status?: ReactNode; extra?: ReactNode }) {
  const ext = extOfName(file.name).toUpperCase() || "FILE";
  return (
    <div className="doc-card" data-testid="attachment">
      <span className="doc-ext" aria-hidden="true">{ext}</span>
      <div className="doc-b">
        <div className="doc-n">{file.name}</div>
        {status ? <div>{status}</div> : null}
        {meta ? <div className="doc-m">{meta}</div> : null}
        <div className="doc-a"><AttachmentActions file={file} extra={extra} /></div>
      </div>
    </div>
  );
}
