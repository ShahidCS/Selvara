import { test, expect, type Page } from "@playwright/test";
import { gotoModule, nextPush, openAs } from "./helpers";

/* WS2 (phase 1b): View and Download for attachments, in the demonstration build (production files come from the server; its rules are in
   tests/unit/files.test.ts). Evidence uses the shared attachment card: View opens the viewer in the app's modal; a demonstration record's file
   exists by name only and the viewer says so; a file chosen in this tab is shown from its bytes: a PDF is drawn by PDF.js under the site's
   own Content-Security-Policy (no violation), with page and zoom controls that work from the keyboard. Synthetic files only. */

/** A small, valid PDF with `pages` pages of text (synthetic), with a correct cross-reference table. */
function pdf(pages: number): Buffer {
  const objs: string[] = [];
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ");
  objs.push("<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let i = 0; i < pages; i++) {
    const text = `BT /F1 24 Tf 72 720 Td (Synthetic evidence, page ${i + 1}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  let out = "%PDF-1.7\n"; const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

async function watchCsp(p: Page) {
  await p.addInitScript(() => { (window as unknown as { __cspv: string[] }).__cspv = []; document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { __cspv: string[] }).__cspv.push(`${e.violatedDirective} ${e.blockedURI}`)); });
}
const violations = (p: Page) => p.evaluate(() => (window as unknown as { __cspv?: string[] }).__cspv ?? []);

async function attach(p: Page, name: string, buffer: Buffer, mimeType: string) {
  await p.getByRole("button", { name: "Attach file" }).click();
  const dlg = p.getByRole("dialog", { name: "Attach file" });
  await dlg.getByLabel("Or choose a file to try the viewer (optional)").setInputFiles({ name, mimeType, buffer });
  await expect(dlg.getByLabel(/^File name/)).toHaveValue(name);
  await dlg.getByRole("button", { name: "Attach" }).click();
  await expect(dlg).toBeHidden();
}

test("evidence: a demonstration file says it needs the production server; a PDF chosen in this tab is drawn with page and zoom controls, without a CSP violation", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin");
  const p = s.page; await watchCsp(p);
  await gotoModule(p, "/ws/evidence");
  await nextPush(p, "/ws/evidence/EV-205");
  const files = p.getByRole("heading", { level: 2, name: "Attachments" }).locator("xpath=ancestor::div[contains(@class,'card')][1]");
  const seeded = files.getByTestId("attachment").first();
  await expect(seeded.getByRole("button", { name: /^Download / })).toBeDisabled();
  await seeded.getByRole("button", { name: /^View / }).click();
  let dlg = p.getByRole("dialog");
  await expect(dlg.getByRole("status")).toContainText("Viewing and downloading files needs the production server");
  await p.keyboard.press("Escape"); await expect(dlg).toBeHidden();
  await expect(seeded.getByRole("button", { name: /^View / })).toBeFocused(); // focus goes back to the button that opened it

  await attach(p, "board-minutes.pdf", pdf(3), "application/pdf");
  const card = files.getByTestId("attachment").filter({ hasText: "board-minutes.pdf" });
  await expect(card.getByRole("button", { name: "Remove board-minutes.pdf" })).toBeVisible(); // Remove stays next to it
  await card.getByRole("button", { name: "View board-minutes.pdf" }).click();
  dlg = p.getByRole("dialog", { name: "board-minutes.pdf" });
  const bar = dlg.getByRole("toolbar", { name: "Pages and zoom of board-minutes.pdf" });
  await expect(bar.getByText(/of 3/)).toBeVisible();
  const canvas = dlg.getByRole("img", { name: "board-minutes.pdf, page 1 of 3" });
  await expect(canvas).toBeVisible();
  // something was drawn: the canvas is not blank
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => { const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; let dark = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128 && d[i + 3] > 0) dark++; return dark; })).toBeGreaterThan(50);
  await expect(bar.getByRole("button", { name: "Previous page" })).toBeDisabled();
  await bar.getByRole("button", { name: "Next page" }).click();
  await expect(dlg.getByRole("img", { name: "board-minutes.pdf, page 2 of 3" })).toBeVisible();
  // the keyboard on the page itself: End, Home, + to zoom in
  await dlg.getByTestId("pdf-frame").focus();
  await p.keyboard.press("End"); await expect(dlg.getByRole("img", { name: "board-minutes.pdf, page 3 of 3" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Next page" })).toBeDisabled();
  await p.keyboard.press("Home"); await expect(dlg.getByRole("img", { name: "board-minutes.pdf, page 1 of 3" })).toBeVisible();
  const before = await canvas.evaluate((c: HTMLCanvasElement) => c.width);
  await bar.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(before);
  await bar.getByLabel("Page number").fill("2"); await bar.getByLabel("Page number").press("Enter");
  await expect(dlg.getByRole("img", { name: "board-minutes.pdf, page 2 of 3" })).toBeVisible();
  // focus stays inside the viewer, and Download is offered for a file the browser holds
  for (let i = 0; i < 12; i++) { await p.keyboard.press("Tab"); expect(await dlg.evaluate((d) => d.contains(document.activeElement))).toBe(true); }
  await expect(dlg.getByRole("button", { name: "Download" })).toBeVisible();
  await p.keyboard.press("Escape"); await expect(dlg).toBeHidden();
  expect(await violations(p)).toEqual([]);
  expect(s.errors).toEqual([]);
  await s.close();
});

test("evidence: a CSV is a table of text cells (formulas are not calculated), text is shown as text, an Office file has no preview", async ({ browser }, ti) => {
  const s = await openAs(browser, ti, "admin");
  const p = s.page; await watchCsp(p);
  await gotoModule(p, "/ws/evidence");
  await nextPush(p, "/ws/evidence/EV-206");
  await attach(p, "export.csv", Buffer.from('user,role,note\r\nava,admin,"=HYPERLINK(""https://example.test"")"\r\nben,"viewer, read only",<b>bold</b>\r\n'), "text/csv");
  await p.getByRole("button", { name: "View export.csv" }).click();
  let dlg = p.getByRole("dialog", { name: "export.csv" });
  const table = dlg.getByRole("region", { name: "Contents of export.csv" }).getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText(["user", "role", "note"]);
  await expect(table.getByRole("cell", { name: '=HYPERLINK("https://example.test")' })).toBeVisible();
  await expect(table.getByRole("cell", { name: "viewer, read only" })).toBeVisible();
  await expect(table.getByRole("cell", { name: "<b>bold</b>" })).toBeVisible(); // markup stays text
  await expect(table.locator("b")).toHaveCount(0); await expect(table.locator("a")).toHaveCount(0);
  await p.keyboard.press("Escape");
  await attach(p, "notes.txt", Buffer.from("Line one\n<script>alert(1)</script>\n"), "text/plain");
  await p.getByRole("button", { name: "View notes.txt" }).click();
  dlg = p.getByRole("dialog", { name: "notes.txt" });
  await expect(dlg.getByLabel("Text of notes.txt")).toHaveText("Line one\n<script>alert(1)</script>\n");
  await expect(dlg.locator("script")).toHaveCount(0);
  await p.keyboard.press("Escape");
  await attach(p, "policy.docx", Buffer.from("PK synthetic"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  await p.getByRole("button", { name: "View policy.docx" }).click();
  dlg = p.getByRole("dialog", { name: "policy.docx" });
  await expect(dlg.getByRole("status")).toHaveText("Preview isn't available for this file type. Download it to open it.");
  await expect(dlg.getByRole("button", { name: "Download" })).toBeVisible();
  await p.keyboard.press("Escape");
  expect(s.dialogs).toEqual([]);
  expect(await violations(p)).toEqual([]);
  expect(s.errors).toEqual([]);
  await s.close();
});
