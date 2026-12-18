/* A minimal valid one-page PDF for the tests (phase 3b: protected files are stamped with pdf-lib, which refuses a PDF it cannot read).
   `note` goes in a comment line, so two fixtures with different notes have different bytes (and SHA-256). Synthetic content only. */
export function onePagePdf(note = "synthetic test file"): Uint8Array {
  return new TextEncoder().encode(`%PDF-1.4\n% ${note.replace(/[\r\n]/g, " ")}\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`);
}
