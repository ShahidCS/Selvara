import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";

vi.mock("next/router", () => ({ useRouter: () => ({ events: { on: () => undefined, off: () => undefined }, asPath: "/", pathname: "/", push: async () => true }) }));
import { LayerProvider } from "@/components/shell/LayerProvider";
import { Attachment, AttachmentActions } from "@/components/kit/Attachment";
import { AttachmentViewer, DEMO_NO_BYTES } from "@/components/kit/AttachmentViewer";
import { parseCsvPreview } from "@/lib/csvPreview";
import { fileCan, fileUseBlock, previewKind, PREVIEW_UNAVAILABLE, FILE_MATRIX, WS_FILE_SURFACES } from "@/lib/fileAccess";
import { memberFile, publicTrustFile, vendorPortalFile } from "@/services/files";

/* WS2 (phase 1b): the browser side of View and Download. The kit renders on the server here (no DOM in this suite): the buttons follow what
   the server reported, the viewer's states say what is going on in words and an icon, and a CSV is parsed as text. The interactive parts
   (focus kept in the viewer, Escape, PDF pages and zoom) are covered in e2e/attachments.spec.ts. */
const inLayer = (n: React.ReactNode) => html(<LayerProvider>{n}</LayerProvider>);

describe("WS2: the shared rules, as the browser uses them for hints", () => {
  it("View and Download are separate rules per surface, deny by default", () => {
    expect(fileCan("evidence", "auditor")).toEqual({ view: true, download: true });
    expect(fileCan("evidence", "employee")).toEqual({ view: false, download: false });
    expect(fileCan("vendor-q", "owner")).toEqual({ view: true, download: true });
    expect(fileCan("vendor-q", "analyst")).toEqual({ view: true, download: false }); // BP-027: assesses the vendor, view only
    expect(fileCan("vendor-q", "employee")).toEqual({ view: false, download: false });
    expect(fileUseBlock("kb", "vendor", "view")).toBe("You do not have permission to open this file.");
    expect(fileUseBlock("trust-public", "admin", "download")).not.toBeNull(); // no member role reaches the public surfaces' rules
    expect(fileUseBlock("nope" as never, "admin", "view")).not.toBeNull();
    for (const s of WS_FILE_SURFACES) expect(FILE_MATRIX[s].view.length).toBeGreaterThan(10);
  });
  it("previews by type: PDF and pictures drawn from their bytes, email, CSV and text as JSON, Office not at all", () => {
    expect(["a.pdf", "b.PNG", "c.jpeg", "d.eml", "e.msg", "f.csv", "g.txt", "h.docx", "i.xlsx", "j.odp", "noext"].map(previewKind)).toEqual(["pdf", "image", "image", "email", "email", "csv", "text", "none", "none", "none", "none"]);
  });
  it("file addresses are Selvara's own endpoints, encoded", () => {
    expect(memberFile("evidence", "EV-1", "a/b")).toBe("/files/evidence/EV-1/a%2Fb");
    expect(publicTrustFile("acme-eu", "TRS-1")).toBe("/trust-public/acme-eu/files/TRS-1");
    expect(vendorPortalFile("G1")).toBe("/vendor-portal/files/G1");
  });
});

describe("WS2: the Attachment kit component", () => {
  it("shows View and Download as the server reported, with the file's name in their accessible names", () => {
    const both = inLayer(<AttachmentActions file={{ name: "minutes.pdf", base: "/files/evidence/EV-1/f1", can: { view: true, download: true } }} />);
    expect(both).toContain('aria-label="View minutes.pdf"'); expect(both).toContain('aria-label="Download minutes.pdf"'); expect(both).not.toContain("disabled");
    const viewOnly = inLayer(<AttachmentActions file={{ name: "minutes.pdf", base: "/files/evidence/EV-1/f1", can: { view: true, download: false } }} />);
    expect(viewOnly).toContain("View minutes.pdf"); expect(viewOnly).not.toContain("Download minutes.pdf");
    expect(inLayer(<AttachmentActions file={{ name: "x.pdf", base: "/files/kb/K/K", can: { view: false, download: false } }} />)).not.toContain("<button");
  });
  it("in the demonstration a file without bytes offers View (which explains) and a disabled Download that says why", () => {
    const m = inLayer(<AttachmentActions file={{ name: "access-review.pdf" }} />);
    expect(m).toMatch(/aria-label="Download access-review.pdf" disabled="" title="Downloading needs the production server"/);
  });
  it("a card keeps the surface's own actions (Remove) next to View and Download", () => {
    const m = inLayer(<Attachment file={{ name: "rack.png", base: "/files/evidence/EV-1/f2", can: { view: true, download: true } }} meta="12 KB" extra={<button type="button">Remove</button>} />);
    expect(m).toContain('class="doc-ext" aria-hidden="true">PNG<'); expect(m).toContain("12 KB"); expect(m).toMatch(/Download rack\.png.*Remove/s);
  });
});

describe("WS2: the viewer's states, in words and an icon", () => {
  it("Office: not available, with Download; a demonstration file: needs the production server; no permission: says so", () => {
    const office = html(<AttachmentViewer file={{ name: "policy.docx", base: "/files/kb/K/K", can: { view: true, download: true } }} download={() => undefined} />);
    expect(office).toContain(PREVIEW_UNAVAILABLE.replace("'", "&#x27;")); expect(office).toContain('role="status"'); expect(office).toContain("<svg");
    expect(html(<AttachmentViewer file={{ name: "minutes.pdf" }} />)).toContain(DEMO_NO_BYTES);
    expect(html(<AttachmentViewer file={{ name: "minutes.pdf", base: "/files/evidence/EV-1/f1", can: { view: false, download: true } }} />)).toContain("You do not have permission to preview this file.");
    expect(html(<AttachmentViewer file={{ name: "minutes.pdf", base: "/files/evidence/EV-1/f1", can: { view: true, download: true } }} />)).toContain("Opening minutes.pdf"); // loading: a busy region
  });
});

describe("WS2: CSV laid out as text", () => {
  it("is quote-aware, keeps formulas as written and caps rows and columns", () => {
    const g = parseCsvPreview('a,b,c\r\n"=SUM(A1:A2)","x, ""y""",3\r\n"multi\nline",+1,@team\r\n', 10, 10);
    expect(g.rows).toEqual([["a", "b", "c"], ["=SUM(A1:A2)", 'x, "y"', "3"], ["multi\nline", "+1", "@team"]]); expect(g.cut).toEqual({ rows: false, cols: false });
    expect(parseCsvPreview("a;b\n1;2\n", 10, 10).rows).toEqual([["a", "b"], ["1", "2"]]); // the delimiter from the first line
    const big = parseCsvPreview(Array.from({ length: 20 }, (_, i) => Array.from({ length: 8 }, (_, j) => `${i}.${j}`).join(",")).join("\n"), 5, 3);
    expect(big.rows).toHaveLength(5); expect(big.cols).toBe(3); expect(big.cut).toEqual({ rows: true, cols: true });
    expect(parseCsvPreview("", 5, 5).rows).toEqual([]);
  });
});
