/* The attachment viewer (WS2, phase 1b), shown in the app's modal (focus kept inside, Escape and the close icon close it, focus goes back
   to the button that opened it). What it shows comes from the server, which checks who may view each time and audits it:
   - PDF: the bytes (as=view) drawn by PDF.js on a canvas (PdfView: no scripting, no eval, no forms);
   - pictures: the stored, re-encoded bytes (as=view), decoded by the browser and drawn on a canvas;
   - email (.eml, .msg), CSV and TXT: the server's JSON preview (as=preview); every value is shown as text, never as HTML. A CSV is laid out
     as a table of text cells (nothing evaluated), at most 500 rows and 50 columns, with a note when more exist;
   - Office documents: no preview (owner decision D4), only the download.
   In the demonstration build, a file chosen in this browser tab is previewed from its bytes; a demonstration record's file exists only by
   name, and the viewer says so instead of pretending. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Chip, Icon, Skeleton } from "@/components/ui";
import { LayerFoot } from "@/components/shell/LayerProvider";
import { PREVIEW_LIMITS, PREVIEW_UNAVAILABLE, PREVIEW_UNAVAILABLE_VIEW_ONLY, UNREADABLE_VIEW_ONLY, previewKind, type FilePreview } from "@/lib/fileAccess";
import { parseCsvPreview } from "@/lib/csvPreview";
import { ApiError } from "@/services/http";
import { fetchFile, fetchPreview } from "@/services/files";
import { PdfView } from "./PdfView";
import { fileName, sessionEnded, type AttachmentRef } from "./Attachment";

export const DEMO_NO_BYTES = "This is demonstration data: the file exists here by name only, so there is nothing to show. Viewing and downloading files needs the production server.";
const message = (e: unknown) => (e instanceof ApiError && e.status > 0 && e.status < 500 ? e.message : "The file could not be opened. Check your connection and try again.");
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

type Loaded = { kind: "pdf"; data: ArrayBuffer } | { kind: "image"; blob: Blob } | { kind: "preview"; p: FilePreview };

/** A notice inside the viewer: an icon and words, never colour alone. */
function Notice({ icon, tone, children, role = "status" }: { icon: string; tone: "info" | "warn" | "bad"; children: React.ReactNode; role?: "status" | "alert" }) {
  return <div className={`banner ${tone === "info" ? "info" : "warn"} att-notice`} role={role}><Icon name={icon} /><span>{children}</span></div>;
}

/** The body of the viewer modal for one file. `download` saves it (shown in the footer when the person may download). */
export function AttachmentViewer({ file, download }: { file: AttachmentRef; download?: () => void }) {
  const kind = previewKind(fileName(file));
  const [state, setState] = useState<{ loading: boolean; error: string; got: Loaded | null }>({ loading: true, error: "", got: null });
  const [attempt, setAttempt] = useState(0);
  const fail = useCallback((error: string) => setState({ loading: false, error, got: null }), []);
  const source = file.local ? "local" : file.base && file.can?.view !== false ? "server" : null;

  useEffect(() => {
    if (kind === "none" || !source) return;
    let live = true;
    const done = (got: Loaded) => { if (!live) return; setState({ loading: false, error: "", got }); if (file.local) file.onLocal?.("view"); };
    (async () => {
      if (kind === "pdf" || kind === "image") {
        const blob = file.local ?? (await fetchFile(file.base!, "view"));
        if (kind === "pdf" || blob.type === "application/pdf") done({ kind: "pdf", data: await blob.arrayBuffer() }); // a stamped picture comes as a PDF
        else done({ kind: "image", blob });
        return;
      }
      if (file.local) {
        // the demonstration: text and CSV from the bytes in this tab (UTF-8); an email needs the server's parser
        if (kind === "email") throw new ApiError(400, "Email previews are built by the production server.");
        const text = new TextDecoder("utf-8").decode(await file.local.arrayBuffer());
        done({ kind: "preview", p: { kind, name: file.name, content: { text: text.slice(0, PREVIEW_LIMITS.TEXT_CHARS), truncated: text.length > PREVIEW_LIMITS.TEXT_CHARS } } });
        return;
      }
      done({ kind: "preview", p: await fetchPreview(file.base!) });
    })().catch((e) => { if (!live) return; if (file.onEnded && sessionEnded(e)) file.onEnded(); else fail(message(e)); });
    return () => { live = false; };
  }, [file, kind, source, attempt, fail]);

  const notShown = useCallback((error: string) => fail(file.can?.download === false ? UNREADABLE_VIEW_ONLY : error), [fail, file]);
  const foot = download && file.can?.download !== false ? <LayerFoot><button type="button" className="btn btn-primary" onClick={download}><Icon name="download" />Download</button></LayerFoot> : null;
  if (!file.base && !file.local) return <Notice icon="alert" tone="info">{DEMO_NO_BYTES}</Notice>;
  if (kind === "none") return <><Notice icon="alert" tone="info">{file.can?.download === false ? PREVIEW_UNAVAILABLE_VIEW_ONLY : PREVIEW_UNAVAILABLE}</Notice>{foot}</>;
  if (!source) return <><Notice icon="alert" tone="info">You do not have permission to preview this file.</Notice>{foot}</>;
  let body: React.ReactNode;
  if (state.error) body = <div className="att-error"><Notice icon="alert" tone="bad" role="alert">{state.error}</Notice><button type="button" className="btn btn-secondary sm" onClick={() => { setState({ loading: true, error: "", got: null }); setAttempt((n) => n + 1); }}><Icon name="refresh" />Try again</button></div>;
  else if (state.loading || !state.got) body = <Skeleton rows={4} label={`Opening ${file.name}`} />;
  else if (state.got.kind === "pdf") body = <PdfView data={state.got.data} name={file.name} onError={notShown} />;
  else if (state.got.kind === "image") body = <ImageView blob={state.got.blob} name={file.name} onError={notShown} />;
  else body = <>{state.got.p.stamp ? <p className="field help" data-testid="preview-stamp">{state.got.p.stamp}</p> : null}<PreviewBody p={state.got.p} /></>;
  return <div className="att-viewer" data-testid="attachment-viewer">{body}{foot}</div>;
}

/** A picture decoded by the browser and drawn on a canvas, at most its own size and the viewer's width. */
function ImageView({ blob, name, onError }: { blob: Blob; name: string; onError: (m: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let live = true;
    createImageBitmap(blob).then((bmp) => {
      const c = ref.current; if (!live || !c) { bmp.close(); return; }
      c.width = bmp.width; c.height = bmp.height; c.getContext("2d")?.drawImage(bmp, 0, 0); bmp.close();
    }, () => { if (live) onError("This picture could not be shown. Download it to open it."); });
    return () => { live = false; };
  }, [blob, onError]);
  return <div className="att-img"><canvas ref={ref} role="img" aria-label={name} data-testid="image-canvas" /></div>;
}

function PreviewBody({ p }: { p: FilePreview }) {
  const save = !p.stamp; // a stamped preview is for viewing only: nothing about downloading
  if (p.kind === "text") return <>{p.content.truncated ? <Notice icon="alert" tone="info">Showing the first {PREVIEW_LIMITS.TEXT_CHARS.toLocaleString("en-GB")} characters.{save ? " Download the file to see all of it." : ""}</Notice> : null}<pre className="att-pre" tabIndex={0} aria-label={`Text of ${p.name}`}>{p.content.text}</pre></>;
  if (p.kind === "csv") return <CsvTable text={p.content.text} truncated={p.content.truncated} name={p.name} save={save} />;
  const c = (p as Extract<FilePreview, { kind: "email" }>).content; const h = c.headers;
  return (
    <div className="att-email">
      <dl className="meta-grid">
        <dt>From</dt><dd>{h.from || "—"}</dd><dt>To</dt><dd>{h.to || "—"}</dd>{h.cc ? <><dt>Cc</dt><dd>{h.cc}</dd></> : null}
        <dt>Date</dt><dd>{h.date || "—"}</dd><dt>Subject</dt><dd className="strong">{h.subject || "(no subject)"}</dd>
      </dl>
      {c.bodyFrom === "html" ? <p className="field help"><Icon name="eye" /> This email has only a formatted (HTML) body. It is shown as plain text: no images, links or scripts are loaded.</p> : null}
      {c.truncated ? <Notice icon="alert" tone="info">Part of this email is not shown.{save ? " Download it to see all of it." : ""}</Notice> : null}
      <pre className="att-pre" tabIndex={0} aria-label="Message">{c.body || "(no text)"}</pre>
      <h4 className="sectitle">Attachments ({c.attachments.length})</h4>
      {c.attachments.length ? <ul className="att-list">{c.attachments.map((a, i) => <li key={i}><Icon name="evidence" /> <span className="strong">{a.name}</span> <span className="sub">{kb(a.size)}</span></li>)}</ul>
        : <p className="field help">None.</p>}
      {c.attachments.length ? <p className="field help">Attachments inside an email are listed only.{save ? " Download the email to open them." : ""}</p> : null}
    </div>
  );
}

function CsvTable({ text, truncated, name, save }: { text: string; truncated: boolean; name: string; save: boolean }) {
  const g = parseCsvPreview(text, PREVIEW_LIMITS.CSV_ROWS, PREVIEW_LIMITS.CSV_COLS);
  const cut = truncated || g.cut.rows || g.cut.cols;
  if (!g.rows.length) return <p className="field help">This file is empty.</p>;
  const [head, ...rest] = g.rows;
  return (
    <>
      {cut ? <Notice icon="alert" tone="info">Showing at most {PREVIEW_LIMITS.CSV_ROWS} rows and {PREVIEW_LIMITS.CSV_COLS} columns.{save ? " Download the file to see all of it." : ""}</Notice> : null}
      <p className="field help"><Chip cls="neutral" icon="eye">Text only</Chip> Cells are shown exactly as written; formulas are not calculated.</p>
      <div className="tbl-wrap att-csv" tabIndex={0} role="region" aria-label={`Contents of ${name}`}>
        <table className="tbl"><thead><tr>{Array.from({ length: g.cols }, (_, i) => <th key={i} scope="col">{head[i] ?? ""}</th>)}</tr></thead>
          <tbody>{rest.map((r, ri) => <tr key={ri}>{Array.from({ length: g.cols }, (_, i) => <td key={i}>{r[i] ?? ""}</td>)}</tr>)}</tbody></table>
      </div>
    </>
  );
}
