/* A PDF drawn by PDF.js (pdfjs-dist, owner decision D5) for the attachment viewer (WS2, phase 1b). The file is untrusted, so PDF.js runs
   with everything that can execute or fetch switched off, and only draws pages onto a canvas:
   - no eval (PDF.js 6 has no eval or new Function path, and the site's CSP has no 'unsafe-eval' either), no WebAssembly (useWasm: false), no XFA forms, no
     scripting (the viewer layer that runs PDF JavaScript is not used at all), no annotation or form layer (annotationMode DISABLE), no text
     layer; no fonts, character maps, colour profiles or wasm fetched from anywhere (no URLs given);
   - the worker is PDF.js's own, bundled into the app and served from the app's origin (worker-src 'self'); pdf.js is loaded only when a
     PDF is opened (a separate chunk, never during server rendering). No change to the site's Content-Security-Policy was needed.
   Controls: previous and next page, a page number field, zoom out, zoom in and fit to width, all native buttons with labels; on the page
   itself, Arrow keys and Page Up/Down change page, + and - zoom, Home and End go to the first and last page. The current page is announced
   politely. The canvas is labelled with the file name and page; its text is not exposed to screen readers (download the file for that). */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { Icon } from "@/components/ui";

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
type Pdfjs = typeof import("pdfjs-dist");
let loading: Promise<Pdfjs> | null = null;
/** pdf.js, loaded once, in the browser only. Its own webpack entry starts PDF.js's worker as a module worker bundled into this app (a chunk
 *  under /_next/static, so worker-src 'self' allows it); during server rendering nothing of it runs. */
function pdfjs(): Promise<Pdfjs> {
  loading ??= import("pdfjs-dist/webpack.mjs").then((m) => m as Pdfjs);
  return loading;
}

export function PdfView({ data, name, onError }: { data: ArrayBuffer; name: string; onError: (message: string) => void }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1); const [typed, setTyped] = useState("1");
  const [zoom, setZoom] = useState<number | "fit">("fit"); const [scale, setScale] = useState(1);
  const canvas = useRef<HTMLCanvasElement>(null); const frame = useRef<HTMLDivElement>(null); const task = useRef<RenderTask | null>(null);
  const pages = doc?.numPages ?? 0;

  useEffect(() => {
    let live = true; let opened: PDFDocumentProxy | null = null;
    pdfjs().then(async (m) => {
      // a copy: PDF.js takes ownership of the buffer it is given
      // PDF.js 6 has no eval or new Function path left (its isEvalSupported option was removed); the CSP forbids eval as well
      const loadingTask = m.getDocument({ data: new Uint8Array(data.slice(0)), enableXfa: false, useWasm: false, useSystemFonts: true, verbosity: m.VerbosityLevel.ERRORS, stopAtErrors: false });
      opened = await loadingTask.promise;
      if (live) setDoc(opened); else void opened.loadingTask.destroy();
    }).catch(() => { if (live) onError("This PDF could not be shown. Download it to open it."); });
    return () => { live = false; task.current?.cancel(); void opened?.loadingTask.destroy(); }; // PDF.js 6: a document is closed through its loading task
  }, [data, onError]);

  const draw = useCallback(async () => {
    if (!doc || !canvas.current || !frame.current) return;
    const m = await pdfjs(); const p = await doc.getPage(page);
    const base = p.getViewport({ scale: 1 });
    const s = zoom === "fit" ? Math.max(0.25, Math.min(4, (frame.current.clientWidth - 2) / base.width)) : zoom; setScale(s);
    const viewport = p.getViewport({ scale: s }); const ratio = window.devicePixelRatio || 1;
    const c = canvas.current; c.width = Math.floor(viewport.width * ratio); c.height = Math.floor(viewport.height * ratio);
    c.style.width = `${Math.floor(viewport.width)}px`; c.style.height = `${Math.floor(viewport.height)}px`;
    task.current?.cancel();
    const t = p.render({ canvas: c, viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined, annotationMode: m.AnnotationMode.DISABLE });
    task.current = t;
    try { await t.promise; } catch (e) { if ((e as { name?: string })?.name !== "RenderingCancelledException") onError("This page could not be drawn. Download the file to open it."); }
  }, [doc, page, zoom, onError]);
  useEffect(() => { void draw(); }, [draw]);

  const go = (n: number) => { if (!pages) return; const v = Math.min(pages, Math.max(1, n)); setPage(v); setTyped(String(v)); };
  const zoomBy = (dir: 1 | -1) => { const cur = zoom === "fit" ? scale : zoom; const next = dir > 0 ? ZOOMS.find((z) => z > cur + 0.01) : [...ZOOMS].reverse().find((z) => z < cur - 0.01); if (next) setZoom(next); };
  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (k === "ArrowRight" || k === "ArrowDown" || k === "PageDown") go(page + 1);
    else if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp") go(page - 1);
    else if (k === "Home") go(1); else if (k === "End") go(pages);
    else if (k === "+" || k === "=") zoomBy(1); else if (k === "-") zoomBy(-1);
    else return;
    e.preventDefault();
  };
  const pct = Math.round((zoom === "fit" ? scale : zoom) * 100);
  return (
    <div className="pdfv">
      <div className="pdfv-bar" role="toolbar" aria-label={`Pages and zoom of ${name}`}>
        <button type="button" className="btn btn-ghost sm" onClick={() => go(page - 1)} disabled={!pages || page <= 1} aria-label="Previous page"><Icon name="chevl" />Previous</button>
        <label className="pdfv-page">Page <input className="input" inputMode="numeric" aria-label="Page number" value={typed} disabled={!pages}
          onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(0, 5))} onBlur={() => go(Number(typed) || page)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); go(Number(typed) || page); } }} /> of {pages || "…"}</label>
        <button type="button" className="btn btn-ghost sm" onClick={() => go(page + 1)} disabled={!pages || page >= pages} aria-label="Next page">Next<Icon name="chevron" /></button>
        <span className="pdfv-sep" aria-hidden="true" />
        <button type="button" className="btn btn-ghost sm" onClick={() => zoomBy(-1)} disabled={!pages || (zoom === "fit" ? scale : zoom) <= ZOOMS[0]} aria-label="Zoom out">−</button>
        <output className="pdfv-zoom" aria-live="off" aria-label="Zoom">{pages ? `${pct}%` : "…"}</output>
        <button type="button" className="btn btn-ghost sm" onClick={() => zoomBy(1)} disabled={!pages || (zoom === "fit" ? scale : zoom) >= ZOOMS[ZOOMS.length - 1]} aria-label="Zoom in">+</button>
        <button type="button" className="btn btn-ghost sm" onClick={() => setZoom("fit")} disabled={!pages || zoom === "fit"}>Fit width</button>
      </div>
      <p className="vh" aria-live="polite">{pages ? `Page ${page} of ${pages}` : "Opening the PDF"}</p>
      <div ref={frame} className="pdfv-frame" tabIndex={0} onKeyDown={onKey} aria-label={`${name}: use the arrow keys to change page, plus and minus to zoom`} data-testid="pdf-frame">
        {!pages ? <div className="skel pdfv-skel" aria-hidden="true" /> : null}
        <canvas ref={canvas} role="img" aria-label={pages ? `${name}, page ${page} of ${pages}` : `${name}, loading`} data-testid="pdf-canvas" />
      </div>
    </div>
  );
}
