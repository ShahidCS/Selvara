/* A minimal valid one-page PDF for the tests (phase 3b: protected files are stamped with pdf-lib, which refuses a PDF it cannot read).
   `note` goes in a comment line, so two fixtures with different notes have different bytes (and SHA-256). Synthetic content only. */
import { inflateSync } from "node:zlib";
import { PDFDocument, PDFRawStream, StandardFonts } from "pdf-lib";

export function onePagePdf(note = "synthetic test file", size: [number, number] = [200, 200]): Uint8Array {
  return new TextEncoder().encode(`%PDF-1.4\n% ${note.replace(/[\r\n]/g, " ")}\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${size[0]} ${size[1]}]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`);
}
/** The text drawn on the first page of a stamped PDF, in order (the diagonal, then the footer), with the width of each as drawn and the room
 *  it has: the page's diagonal, or its width less the margins. */
export async function drawnText(bytes: Uint8Array): Promise<{ text: string; width: number; room: number }[]> {
  const doc = await PDFDocument.load(bytes); const page = doc.getPage(0); const { width, height } = page.getSize(); const font = await doc.embedFont(StandardFonts.Helvetica);
  const arr = page.node.normalizedEntries().Contents!; let ops = "";
  for (let i = 0; i < arr.size(); i++) { const x = arr.lookup(i); if (x instanceof PDFRawStream) ops += `${inflateSync(x.contents).toString("latin1")}\n`; }
  return [...ops.matchAll(/ ([\d.]+) Tf[^]*?<([0-9A-Fa-f]+)> Tj/g)].map((m, i) => {
    const text = Buffer.from(m[2], "hex").toString("latin1"); return { text, width: font.widthOfTextAtSize(text, Number(m[1])), room: i ? width - 24 : Math.hypot(width, height) };
  });
}
