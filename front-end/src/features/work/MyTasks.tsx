import { Chip, Empty } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { getMe, wsLog } from "@/lib/audit";
import { useData, useModState } from "@/lib/store";
import { SodError } from "@/lib/sod";
import { ackOf, publishedPolicies, publishedText, tasksFor, type MeTask } from "@/lib/me";
import { openPolicyAck } from "@/components/kit/PolicyAck";
import { acknowledge } from "@/services/me";

const KIND: Record<MeTask["kind"], string> = { Review: "info", Acknowledge: "neutral", Training: "ok", Reply: "warn" };

/** Open task count shared with the greeting (same rule as the board: done = acknowledged policy or clicked task). The list includes the policies
 *  the person still has to acknowledge (lib/me.ts tasksFor). */
export function useTasks(role: string) {
  useData();
  const user = getMe().name;
  const [done, setDone] = useModState<Record<string, boolean>>(`me.done.${role}`, {});
  const tasks = tasksFor(role, user).map((t) => ({ ...t, isDone: t.ack ? !!ackOf(user, t.ack) : !!done[t.id] }));
  return { tasks, markDone: (id: string) => setDone((d) => ({ ...d, [id]: true })) };
}

export default function MyTasks({ role }: { role: string }) {
  const L = useLayer();
  const { tasks, markDone } = useTasks(role);
  const run = async (t: MeTask) => {
    /* B3 (B2-14): the policy text opens first, as on My Work › Policies; the acknowledgement is recorded only from under it */
    if (t.ack) {
      const p = publishedPolicies().find((x: { id: string }) => x.id === t.ack) as { id: string; name: string; ver: string; owner: string } | undefined;
      if (!p) { L.toast("This policy is not published, so it cannot be acknowledged", false); return; }
      openPolicyAck(L, { name: p.name, ver: p.ver, owner: p.owner, text: publishedText(p.id), run: async () => {
        const a = await acknowledge(getMe().name, p.id);
        if (!a) throw new SodError("This policy is not published, so it cannot be acknowledged.");
        wsLog("policy.acknowledged", `${p.name} v${a.ver}`, "Policy");
        return `Acknowledged ${p.name} — recorded with timestamp in the audit log`;
      } });
      return;
    }
    markDone(t.id); if (t.doneMsg) L.toast(t.doneMsg);
  };
  return (
    <div className="card" style={{ flex: "1 1 420px" }}>
      <div className="c-head"><h2>My tasks</h2></div>
      <div className="c-body flush">
        {tasks.length === 0 ? <Empty compact icon="check" title="No open tasks">Nothing is waiting on you.</Empty> : (
          <ul style={{ listStyle: "none", margin: 0, padding: "0 16px" }}>
            {tasks.map((t) => (
              <li key={t.id} style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", padding: "10px 0", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}><Chip cls={KIND[t.kind] || "neutral"}>{t.kind}</Chip><span style={{ fontWeight: 600 }}>{t.title}</span></div>
                  <div className="sub" style={{ fontSize: ".75rem", marginTop: 2 }}>{t.detail}</div>
                </div>
                <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <span style={{ fontSize: ".75rem", fontWeight: 600, whiteSpace: "nowrap", color: t.isDone ? "var(--ok-ink)" : t.late ? "var(--bad-ink)" : "var(--muted)" }}>{t.isDone ? "Completed" : t.due}</span>
                  <button className={`btn sm ${t.isDone ? "btn-secondary" : "btn-primary"}`} disabled={t.isDone} onClick={() => run(t)}>{t.isDone ? "Done" : t.btn}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
