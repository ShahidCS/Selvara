/* BP-028: the Suspend and Resume dialogs, the same in production and in the demonstration. The server decides (server/ws/suspension.ts). */
import { askReason } from "@/components/kit/ReasonDialog";
import type { LayerApi } from "@/components/shell/LayerProvider";
import { sentence } from "@/lib/format";
import { REASON_MIN } from "@/lib/rules";
import { resumeMember, suspendMember } from "@/services/team";

/** `lastOther`: suspending this person leaves the signed-in admin alone, and resuming a privileged person needs a second admin. */
export function openSuspend(L: LayerApi, m: { id: string; name: string; lastOther?: boolean }) {
  askReason(L, { title: `Suspend ${m.name}`, label: "Reason", confirm: "Suspend member", danger: true, min: REASON_MIN,
    intro: <>They are signed out of this company now and cannot sign in to it until they are resumed. Their API keys and AI agents stop, and delegations to and from them end. Their role, work and other companies do not change; extra duties and the deputy role end and are given again if still needed.{m.lastOther ? <> <b>You would be the only active admin.</b> Resuming {m.name} needs a second admin, so you would have to appoint another one first.</> : null}</>,
    run: async (reason) => { const r = await suspendMember(m.id, reason); return `${m.name} is suspended${r.warning ? `. ${r.warning}` : ""}`; } });
}
export function openResume(L: LayerApi, m: { id: string; name: string; reason?: string }) {
  askReason(L, { title: `Resume ${m.name}`, label: "Reason", confirm: "Resume member", min: REASON_MIN,
    intro: <>{m.reason ? <>Suspended for: {sentence(m.reason)} </> : null}They can sign in again with the role they had. If they hold privileged access, a second admin approves first (Requests).</>,
    run: async (reason) => { const r = await resumeMember(m.id, reason); return r.pending ? `Request sent: a second admin approves resuming ${m.name}` : `${m.name} is active again`; } });
}
