import { useEffect, useState } from "react";
import { Chip, Segmented, Skeleton, Icon } from "@/components/ui";
import { apiMessage } from "@/components/kit/serverRequests";
import { useLayer } from "@/hooks/useLayer";
import { TYPE_GROUPS, SURFACE_LABEL, SURFACE_TYPES, UPLOAD_SURFACES } from "@/lib/uploadPolicy";
import { API_ON } from "@/lib/rbac";
import * as svc from "@/services/team";

/* WS5 (owner's decision D3): the company's upload size limit, in Team & Rules. 4 MB is the most any upload can be; a company admin may lower
   it to 1, 2 or 3 MB. Applies at once to every upload in the company (evidence, knowledge base, Trust Center documents, vendor portal),
   enforced by the server and recorded in the audit log with the value before and after. Also shows what each upload surface accepts and
   whether uploads are scanned for malware. */
export function UploadLimit({ manage }: { manage: boolean }) {
  const L = useLayer();
  const [cur, setCur] = useState<svc.UploadLimit | null>(null); const [err, setErr] = useState("");
  const load = () => svc.getUploadLimit().then((x) => { setCur(x); setErr(""); }, (e) => setErr(apiMessage(e, "Could not load the upload limit")));
  useEffect(() => { void load(); }, []);
  const pick = async (v: string) => {
    const mb = Number(v); if (!cur || mb === cur.maxMb) return;
    try { await svc.setUploadLimit(mb); await load(); L.toast(`Upload limit: ${mb} MB`); } catch (e) { L.toast(apiMessage(e, "Could not change the upload limit"), false); await load(); }
  };
  if (err) return <p className="errmsg errmsg-inherit" role="alert"><Icon name="alert" /><span>{err}</span></p>;
  if (!cur) return <Skeleton />;
  const sizes = Array.from({ length: cur.max - cur.min + 1 }, (_, i) => String(cur.min + i));
  const scanned = cur.scanner === "configured";
  return (
    <div data-testid="upload-limit">
      <div className="sectitle" style={{ marginTop: 0 }}>Upload size limit</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>The largest file anyone in your company can upload: evidence, knowledge-base documents, Trust Center documents and files from vendors. {cur.max} MB is the most the platform accepts; you can lower it. Applies at once and is recorded in the audit log with the value before and after.</p>
      {manage ? <Segmented<string> label="Upload size limit" value={String(cur.maxMb)} onChange={pick} options={sizes.map((s) => ({ value: s, label: `${s} MB` }))} />
        : <p style={{ margin: 0 }}>{cur.maxMb} MB. Only a company admin can change it.</p>}
      <div className="sectitle" style={{ marginTop: 20 }}>What can be uploaded</div>
      <p className="field help" style={{ margin: "0 0 8px" }}>Every file&apos;s name and content are checked before it is stored: files with macros, scripts, embedded programs or encryption are refused, and pictures are saved again without their metadata. Markdown and JSON files are not accepted.</p>
      <ul style={{ margin: "0 0 8px", paddingLeft: 18 }}>
        {UPLOAD_SURFACES.filter((s) => s !== "logo").map((s) => <li key={s}><strong>{SURFACE_LABEL[s]}:</strong> {TYPE_GROUPS.filter((g) => g.exts.some((x) => SURFACE_TYPES[s].includes(x))).map((g) => g.label.toLowerCase()).join(", ")} ({SURFACE_TYPES[s].join(", ")})</li>)}
        <li><strong>{SURFACE_LABEL.logo}:</strong> PNG pictures, redrawn at 128 pixels</li>
      </ul>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span>Malware scanning:</span>
        {scanned ? <Chip cls="ok" icon="check">Every upload is scanned</Chip> : cur.scanner === "misconfigured" ? <Chip cls="bad" icon="x">Set up incorrectly: uploads are refused until it is fixed</Chip>
          : <Chip cls="warn" icon="alert">{API_ON ? "Not configured: uploads are not scanned" : "Not scanned in the demonstration"}</Chip>}
      </div>
    </div>
  );
}
