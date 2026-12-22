import { useEffect, useState } from "react";
import { Chip, Skeleton, Table, Icon } from "@/components/ui";
import { apiMessage, utcMin } from "@/components/kit/serverRequests";
import type { StorageRow, Verdict, VerdictStatus } from "@/lib/credentialStorage";
import { hasRole } from "@/lib/sod";
import { useApp, useData } from "@/lib/store";
import { apiFetch } from "@/services/http";

/* Gap G5 (ADR-006 VC-31, VC-32; migration 0045): how Supabase Auth stores passwords and authenticator secrets on this project, measured by
   shape (counts only; no hash or secret leaves the database). Platform super admins; read only. */
const CHIP: Record<VerdictStatus, [string, string, string]> = { met: ["ok", "check", "Met"], "not-met": ["bad", "alert", "Not met"], unknown: ["neutral", "dot", "Not known"] };

export function ApiCredentialStorage() {
  const v = useData(); const role = useApp((s) => s.role); const isSuper = hasRole(role, "super");
  const [data, setData] = useState<{ at: number; rows: StorageRow[]; verdicts: Verdict[] } | null>(null); const [err, setErr] = useState("");
  useEffect(() => {
    if (!isSuper) return; let on = true;
    apiFetch<{ at: number; rows: StorageRow[]; verdicts: Verdict[] }>("/admin/security/credential-storage").then((x) => { if (on) { setData(x); setErr(""); } }, (e) => { if (on) setErr(apiMessage(e, "Could not measure the credential storage")); });
    return () => { on = false; };
  }, [v, isSuper]);
  if (!isSuper) return null;
  return (
    <section className="card" aria-labelledby="cs-h">
      <div className="c-head"><h2 id="cs-h">Credential storage, measured</h2><div className="r"><span className="tag num">{data ? utcMin(data.at) : "…"}</span></div></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p className="field help" style={{ margin: 0 }}>Supabase Auth stores passwords and authenticator app secrets; Selvara cannot change how. This counts them on this project by the form they are stored in (never a hash or a secret) and says whether ADR-006&apos;s assumptions hold. A result is evidence for the security owner, not an approval.</p>
        {err ? <p className="errmsg errmsg-inherit" role="alert" style={{ margin: 0 }}><Icon name="alert" /><span>{err}</span></p> : !data ? <Skeleton /> : (
          <div style={{ margin: "0 -16px" }}>
            <Table cols={[{ t: "Check" }, { t: "Result" }, { t: "What was measured" }]}>
              {data.verdicts.map((x) => { const [cls, icon, label] = CHIP[x.status]; return (
                <tr key={x.id}>
                  <td className="strong">{x.title} <span className="muted num">({x.id})</span></td>
                  <td><Chip cls={cls} icon={icon}>{label}</Chip></td>
                  <td style={{ fontSize: "var(--type-body-sm-size)" }}>{x.text}</td>
                </tr>
              ); })}
            </Table>
          </div>
        )}
      </div>
    </section>
  );
}
