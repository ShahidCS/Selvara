/* BP-015: archive, restore and delete a control from its page. The impact (everything that names the control) is read first and shown in the
   dialog with the reason; the service, and in production the server, checks every rule again. */
import { LayerFoot, type LayerApi } from "@/components/shell/LayerProvider";
import { askReason } from "@/components/kit/ReasonDialog";
import { Icon, When } from "@/components/ui";
import { uiMessage } from "@/lib/grcSod";
import { CONTROL_USE_LABELS, type ControlUse } from "@/lib/rulesWs";
import { useApp, useData } from "@/lib/store";
import * as svc from "./services/controls";
import { sentence } from "@/lib/format";

/* eslint-disable @typescript-eslint/no-explicit-any */
const MAX = 5;
/** What names the control, by kind: the number and the first few. */
function Impact({ use }: { use: ControlUse }) {
  return (
    <dl className="meta-grid" data-testid="control-impact">
      {(Object.keys(CONTROL_USE_LABELS) as (keyof ControlUse)[]).filter((k) => k !== "requests" || use[k].length).map((k) => [
        <dt key={k}>{CONTROL_USE_LABELS[k]}</dt>,
        <dd key={k + "-v"}>{use[k].length ? <>{use[k].length}: {use[k].slice(0, MAX).join("; ")}{use[k].length > MAX ? ` and ${use[k].length - MAX} more` : ""}</> : "None"}</dd>,
      ])}
    </dl>
  );
}
/** Reads the impact, then opens the dialog: with the reason to give, or with why it cannot be done now. */
async function withImpact(L: LayerApi, c: any, title: string, blockOf: (i: svc.ControlImpact) => string | null, ask: (i: svc.ControlImpact) => void) {
  let i: svc.ControlImpact; try { i = await svc.controlImpact(c.id); } catch (e) { L.toast(uiMessage(e), false); return; }
  const why = blockOf(i); if (!why) { ask(i); return; }
  L.openModal(title, <><p style={{ margin: "0 0 10px" }}><strong>{c.title}</strong> ({c.id})</p><p className="field help" role="note" style={{ margin: "0 0 10px" }}><Icon name="alert" /> {why}</p><Impact use={i.use} />
    <LayerFoot><button className="btn btn-secondary" data-focus onClick={() => L.closeLayer()}>Close</button></LayerFoot></>);
}
export const openArchive = (L: LayerApi, c: any) => withImpact(L, c, "Archive control", (i) => i.archiveBlock, (i) => askReason(L, {
  title: "Archive control", label: "Why is it archived?", confirm: "Archive control", danger: true, max: 500,
  intro: <><p style={{ margin: "0 0 8px" }}><strong>{c.title}</strong> ({c.id}) leaves every list, count, coverage figure, report and reminder. It stays readable with its history under Controls, Archived. Only a second admin or owner can bring it back.</p><p style={{ margin: "0 0 6px" }}>It is linked to:</p><Impact use={i.use} /></>,
  run: async (reason) => { await svc.archiveControl(c.id, reason); return `${c.id} archived`; },
}));
export const openRestore = (L: LayerApi, c: any) => askReason(L, {
  title: "Restore control", label: "Why is it needed again?", confirm: "Ask to restore", max: 500,
  intro: <><strong>{c.title}</strong> ({c.id}) comes back once another admin or owner approves. Its status then follows its tests and evidence.</>,
  run: async (reason) => { await svc.requestRestore(c.id, reason); return "Restore requested: another admin or owner approves it"; },
});
export const openDelete = (L: LayerApi, c: any, done: () => void) => withImpact(L, c, "Delete control", (i) => i.deleteBlock, () => askReason(L, {
  title: "Delete control", label: "Why is it deleted?", confirm: "Delete control", danger: true, max: 500,
  intro: <><strong>{c.title}</strong> ({c.id}) is removed for good. Nothing was ever recorded on it. The deletion and your reason stay in the audit log.</>,
  run: async (reason) => { await svc.deleteControl(c.id, reason); done(); return `${c.id} deleted`; },
}));

/** On an archived control's page: when, by whom and why, and the restore that waits for a second person. */
export function ArchivedNotice({ L, c }: { L: LayerApi; c: any }) {
  useData(); useApp((s) => s.role);
  const a = svc.pendingRestore(c.id); const why = a ? svc.whyCannotDecideRestore(c.id) : null; const mine = a ? svc.isRequester(a) : false;
  const decide = (d: "approve" | "reject") => askReason(L, { title: d === "approve" ? "Approve restore" : "Reject restore", label: d === "approve" ? "Approval reason" : "Reason", confirm: d === "approve" ? "Approve and restore" : "Reject",
    intro: <><strong>{c.title}</strong> ({c.id}), asked by {a?.requestedBy}: {String(a?.payload?.reason ?? "")}</>,
    run: async (r) => { await svc.decideRestore(c.id, d, r); return d === "approve" ? `${c.id} restored` : "Restore rejected"; } });
  const withdraw = () => svc.decideRestore(c.id, "withdraw").then(() => L.toast("Request withdrawn")).catch((e) => L.toast(uiMessage(e), false));
  return (
    <div className="banner info" role="status" data-testid="control-archived" style={{ marginBottom: 12 }}>
      <Icon name="archive" /> <strong>Archived</strong> by {c.archived.by} <When at={c.archived.at} />: {sentence(c.archived.reason)} It counts nowhere and nothing on it can change until it is restored.
      {a ? <div style={{ marginTop: 8 }}>
        <p style={{ margin: "0 0 6px" }}><Icon name="clock" /> {a.requestedBy} asked to restore it: {String(a.payload?.reason ?? "")}. Another admin or owner decides.</p>
        <div className="btngrp">
          <button className="btn btn-primary btn-decide sm" disabled={!!why} title={why || undefined} onClick={() => decide("approve")}><Icon name="check" />Approve restore</button>
          <button className="btn btn-secondary sm" disabled={!!why} title={why || undefined} onClick={() => decide("reject")}><Icon name="x" />Reject</button>
          {mine ? <button className="btn btn-ghost sm" onClick={withdraw}><Icon name="back" />Withdraw request</button> : null}
        </div>
        {why ? <p className="field help" style={{ margin: "6px 0 0" }}>{why}</p> : null}
      </div> : null}
    </div>
  );
}
