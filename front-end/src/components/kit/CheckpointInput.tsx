import { useRef } from "react";
import { Icon } from "@/components/ui";

/** The server reads at most 2 MB for a checkpoint check (src/pages/api/[...path].ts); a checkpoint is about 170 bytes a company. */
const CHECKPOINT_TEXT_MAX = 1_900_000;

/** LOG-05: a signed audit checkpoint to verify, chosen as its .json file or pasted. Used by the Admin Console (Audit Logs) and a company's
 *  Chain integrity. The text goes to the server unchanged; the server checks the signature. */
export function CheckpointInput({ id, value, onChange, describedBy }: { id: string; value: string; onChange: (v: string) => void; describedBy?: string }) {
  const file = useRef<HTMLInputElement>(null);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > CHECKPOINT_TEXT_MAX) { onChange(""); return; }
    onChange(await f.text());
    if (file.current) file.current.value = "";
  };
  return (
    <div className="field" style={{ margin: 0 }}>
      <label htmlFor={id}>Checkpoint (JSON)</label>
      <textarea className="input num" id={id} maxLength={CHECKPOINT_TEXT_MAX} rows={6} spellCheck={false} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={describedBy}
        placeholder={'{ "version": 1, "kind": "selvara.audit.checkpoint", ... }'} style={{ fontSize: "var(--type-body-sm-size)" }} />
      <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap", alignItems: "center" }}>
        <input ref={file} type="file" className="vh" accept=".json,application/json" tabIndex={-1} aria-hidden="true" onChange={(e) => void pick(e.target.files?.[0])} />
        <button type="button" className="btn btn-secondary sm" onClick={() => file.current?.click()}><Icon name="upload" />Choose file</button>
        <span className="field help" style={{ margin: 0 }}>Choose the stored .json file or paste the JSON from the email, unchanged.</span>
      </div>
    </div>
  );
}
