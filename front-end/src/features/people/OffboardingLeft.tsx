import { useState, useSyncExternalStore } from "react";
import { Chip, Icon, Table } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { sodMessage } from "@/lib/approvalFlow";
import { OFFBOARD_RUN_MAX, offboardLeftText } from "@/lib/offboard";
import type { OffboardingRun } from "@/lib/offboard";
import { continueOffboarding } from "@/services/people";
import { wsMeta } from "@/services/ws";

const NONE: OffboardingRun[] = [];
/** Paging phase 1a (owner decision 7): offboardings that one run did not finish. One run changes at most OFFBOARD_RUN_MAX items; what is
 *  left is shown here to company admins and owners until a later run (Continue offboarding) finishes it. Production only: the server sends
 *  the list with People's data, and decides who may continue (this button is not the control). */
export function OffboardingLeft({ canAct }: { canAct: boolean }) {
  const runs = useSyncExternalStore(wsMeta.subscribe, () => wsMeta.get().offboarding ?? NONE, () => NONE);
  const L = useLayer(); const [busy, setBusy] = useState("");
  if (!runs.length) return null;
  const go = async (id: string, person: string) => {
    setBusy(id);
    try {
      const r = await continueOffboarding(id);
      L.toast(r.status === "Done" ? `Offboarding of ${person} finished` : `Offboarding of ${person} continued. Still left: ${offboardLeftText(r.remaining)}`);
    } catch (e) { L.toast(sodMessage(e, "Could not continue the offboarding"), false); }
    finally { setBusy(""); }
  };
  return (
    <div className="card" style={{ borderLeft: "3px solid var(--warn-ink)" }}>
      <div className="c-head"><h2>Offboarding not finished</h2><div className="r"><Chip cls="warn" icon="alert">{runs.length} not finished</Chip></div></div>
      <div className="c-body" style={{ paddingBottom: 0 }}>
        <p className="field help" style={{ margin: 0 }}>One run changes at most {OFFBOARD_RUN_MAX} items. Membership, sessions and delegations already ended; the rest is still with the person who left until it is continued.</p>
      </div>
      <div className="c-body flush" style={{ padding: 0 }}>
        <Table label="Offboarding not finished" cols={[{ t: "Person" }, { t: "Status" }, { t: "Still left" }, { t: "Items go to" }, { t: "Runs", r: true }, { t: "Last run by" }, { t: "Last run" }, { t: "" }]}>
          {runs.map((x) => (
            <tr key={x.id}>
              <td className="strong">{x.person}<div style={{ fontSize: "var(--type-caption-size)", color: "var(--muted)" }}>{x.id}</div></td>
              <td><Chip cls="warn" icon="clock">Not finished</Chip></td>
              <td style={{ fontSize: "var(--type-caption-size)" }}>{offboardLeftText(x.left)}</td>
              <td style={{ fontSize: "var(--type-caption-size)" }}>{x.transferTo}</td>
              <td className="r num" style={{ fontSize: "var(--type-caption-size)" }}>{x.runs}</td>
              <td style={{ fontSize: "var(--type-caption-size)" }}>{x.lastRunBy}</td>
              <td className="num" style={{ fontSize: "var(--type-caption-size)", whiteSpace: "nowrap" }}>{new Date(x.lastRunAt).toISOString().slice(0, 16).replace("T", " ")} UTC</td>
              <td className="r">{canAct ? <button className="btn btn-secondary sm" disabled={!!busy} aria-label={`Continue offboarding ${x.person}`} onClick={() => go(x.id, x.person)}><Icon name="refresh" />{busy === x.id ? "Continuing…" : "Continue offboarding"}</button> : null}</td>
            </tr>
          ))}
        </Table>
      </div>
    </div>
  );
}
