import { API_ON } from "@/lib/rbac";
import { useEffect, useState } from "react";
import { Empty, Icon, SelectList } from "@/components/ui";
import { useLayer, LayerFoot } from "@/hooks/useLayer";
import { DATA } from "@/lib/data";
import { bumpData, useData } from "@/lib/store";
import { sodMessage } from "@/lib/approvalFlow";
import { isSamePerson } from "@/lib/sod";
import * as svc from "@/services/people";
import { offboardLeftLines, offboardLeftText, type OffboardLeft } from "@/lib/offboard";

/** Offboarding confirmation modal (prototype: pplOffboard / pplDoOffboard). The checklist is informational (it always runs), so it is a list, not checkboxes. */
export function OffboardForm({ id, close }: { id: string; close: () => void }) {
  const L = useLayer(); useData();
  const p = svc.findPerson(id);
  const [xfer, setXfer] = useState("");
  const [held, setHeld] = useState<OffboardLeft | null>(null); const [heldErr, setHeldErr] = useState("");
  useEffect(() => { let on = true; svc.offboardPreview(id).then((x) => { if (on) setHeld(x); }, (e) => { if (on) setHeldErr(sodMessage(e, "Could not count what they hold")); }); return () => { on = false; }; }, [id]);
  if (!p) return <Empty icon="people" title="Person not found">This person is no longer in the workforce list.</Empty>;
  const others: { id: string; name: string }[] = DATA.people.filter((x) => x.id !== id && !x.suspended);
  const priv = svc.isPrivilegedPerson(p); const lines = held ? offboardLeftLines(held) : [];
  const target = xfer || (others.find((x) => isSamePerson(x.name, "J. Avery")) || others[0] || { name: "" }).name;
  const submit = async () => {
    try {
      const r = await svc.offboardPerson(id, target);
      close();
      L.toast(r.pending ? r.name + ": offboarding sent for second approval"
        : r.remaining ? `${r.name} offboarded, ${r.revoked} access grant(s) revoked. Not finished: ${offboardLeftText(r.remaining)} left. Continue it on People.${r.warning ? ` ${r.warning}` : ""}`
        : r.name + " offboarded, " + r.revoked + " access grant(s) revoked" + (r.warning ? `. ${r.warning}` : "")); bumpData();
    } catch (e) { L.toast(sodMessage(e, "Could not complete offboarding"), false); }
  };
  return (
    <>
      <p style={{ margin: "0 0 8px" }}>Offboarding runs the leaver checklist: all access is revoked, the device is reclaimed, and what they own or were asked to do goes to the person you choose in the same step. An approved risk goes back to Draft for its new owner to submit, and a RoPA activity gets a draft with its new owner for approval.</p>
      <ul aria-label="Leaver checklist (always runs)" style={{ listStyle: "none", margin: "0 0 12px", padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        <li style={{ display: "flex", gap: 6, alignItems: "center" }}><Icon name="check" style={{ color: "var(--ok-ink)" }} />Revoke all access and deny open access requests</li>
        <li style={{ display: "flex", gap: 6, alignItems: "center" }}><Icon name="check" style={{ color: "var(--ok-ink)" }} />{API_ON ? "Return the device (your IT team; no device integration is connected)" : "Reclaim device and wipe"}</li>
      </ul>
      <div className="field" aria-live="polite"><b>What {p.name} holds now</b>
        {heldErr ? <p className="errmsg" role="alert" style={{ margin: "4px 0 0" }}><Icon name="alert" /><span>{heldErr}</span></p> : !held ? <p className="help" style={{ margin: "4px 0 0" }}>Counting…</p>
          : lines.length ? <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>{lines.map((l) => <li key={l.key}>{l.text}</li>)}</ul> : <p className="help" style={{ margin: "4px 0 0" }}>Nothing to transfer or revoke.</p>}</div>
      <div className="field"><label htmlFor="ob-xfer">Transfer owned items to</label><SelectList className="select" id="ob-xfer" data-focus value={target} onChange={(e) => setXfer(e.target.value)}>{others.map((x) => <option key={x.id}>{x.name}</option>)}</SelectList></div>
      {priv ? <p className="field help" role="status">This person holds privileged access. A second admin or owner (not you) must approve before offboarding completes.</p> : null}
      <LayerFoot><button className="btn btn-secondary" onClick={close}>Cancel</button><button className="btn btn-danger" onClick={submit}>{priv ? "Request offboarding" : "Complete offboarding"}</button></LayerFoot>
    </>
  );
}
