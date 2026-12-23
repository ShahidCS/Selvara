import { useRef } from "react";
import { Icon } from "@/components/ui";
import { UploadHint, uploadAccept } from "@/components/kit/UploadHint";
import { allowedTypes, VENDOR_UPLOAD_RULE, type VendorFile } from "@/features/vendorportal/lib/vendorSubmission";

/** Evidence picker + status pill. The File is handed to the parent's upload policy gate (WS5); its content is never read or rendered. Name shown as React text. */
export default function EvidenceUpload({ qid, file, onPick, hint }: { qid: string; file?: VendorFile; onPick: (f: File) => void; hint?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const cls = file ? (file.status === "clean" ? "ok" : file.status === "blocked" ? "bad" : "info") : "";
  const text = file ? (file.status === "scanning" ? `${file.name} — checking type and size…` : file.status === "clean" ? `${file.name} — checked, uploaded (demonstration: not scanned for malware)` : `${file.name} can't be attached. ${file.why ?? `Use ${allowedTypes(VENDOR_UPLOAD_RULE)}.`}`) : "";
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
      <button type="button" className="btn btn-secondary" aria-label={`Attach evidence for ${qid}`} onClick={() => ref.current?.click()}>Attach evidence</button>
      <input ref={ref} type="file" hidden {...uploadAccept("vendor-portal")} aria-label={`Evidence file for ${qid}`}
        onChange={(e) => { const f = e.target.files && e.target.files[0]; if (f) onPick(f); e.target.value = ""; }} />
      <UploadHint surface="vendor-portal" maxBytes={VENDOR_UPLOAD_RULE.maxBytes} compact />
      {hint ? <span style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>Suggested: {hint}</span> : null}
      {file ? <span className={"chip " + cls} role="status" style={{ height: "auto", minHeight: 22, whiteSpace: "normal", padding: "3px 8px" }}><Icon name={file.status === "clean" ? "check" : file.status === "blocked" ? "x" : "clock"} />{text}</span> : null}
    </div>
  );
}
