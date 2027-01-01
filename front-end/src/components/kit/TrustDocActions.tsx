/* What a person outside the company can do with one Trust Center document, on the public page and on the page members see: why it cannot be
   opened yet, or View and Download. The server sends the type of the file and what may be done with it, never the file's own name, so the
   document's title names it here. */
import type { FileCan } from "@/lib/fileAccess";
import { AttachmentActions } from "./Attachment";

export interface TrustDoc { id: string; name: string; access: string; file: boolean; open: boolean; type?: string; can?: FileCan }
export function TrustDocActions({ d, base, onEnded }: { d: TrustDoc; base?: string; onEnded?: () => void }) {
  const why = !d.file ? "No file yet" : !d.open ? "Accept the NDA to open it" : d.can && !d.can.view && !d.can.download ? "This file cannot be opened here. Ask your contact at the company." : null;
  return why ? <span className="field help" style={{ margin: 0 }}>{why}</span> : <AttachmentActions file={{ name: d.name, type: d.type, base, can: d.can, onEnded }} />;
}
