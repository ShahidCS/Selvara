import { Chip, Empty, Facts, When } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { getMe, wsLog } from "@/lib/audit";
import { useData } from "@/lib/store";
import { SodError } from "@/lib/sod";
import { ackOf, approvedOn, publishedPolicies, publishedText } from "@/lib/me";
import { openPolicyAck } from "@/components/kit/PolicyAck";
import { acknowledge } from "@/services/me";

/** Read-only approved versions + per-user acknowledgement. No edit or approve controls here by design. */
export default function PublishedPolicies() {
  useData();
  const L = useLayer();
  const user = getMe().name;
  const pubs = publishedPolicies();
  /** The policy text opens first; the acknowledgement is recorded only from under it (B2-14). */
  const ack = (p: { id: string; name: string; ver: string; owner: string }) => openPolicyAck(L, { name: p.name, ver: p.ver, owner: p.owner, text: publishedText(p.id), run: async () => {
    const a = await acknowledge(user, p.id);
    if (!a) throw new SodError("This policy is not published, so it cannot be acknowledged.");
    wsLog("policy.acknowledged", `${p.name} v${a.ver}`, "Policy");
    return `Acknowledged ${p.name} — recorded with timestamp in the audit log`;
  } });
  return (
    <section id="library" className="card" aria-labelledby="me-pub-h">
      <div className="c-head"><h2 id="me-pub-h">Published policies</h2><span className="sub r">Read only · approved versions</span></div>
      <div className="c-body">
        {pubs.length === 0 ? <Empty compact icon="policies" title="No policies are published yet" /> : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 10 }}>
            {pubs.map((p: { id: string; name: string; ver: string; owner: string }) => {
              const a = ackOf(user, p.id);
              return (
                <div key={p.id} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ fontWeight: 600 }}>{p.name}</div>
                  <Facts items={[["Version", p.ver], ["Owner", p.owner], ["Approved", <When key="ap" at={approvedOn(p.id)} />]]} />
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <Chip cls={a ? "ok" : "warn"}>{a ? <>Acknowledged <When at={a.at} /></> : "Not acknowledged"}</Chip>
                    <button className={`btn sm ${a ? "btn-secondary" : "btn-primary"}`} disabled={!!a} onClick={() => ack(p)} aria-label={a ? `${p.name}: done` : `Read & acknowledge ${p.name}`}>{a ? "Done" : "Read & acknowledge"}</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
