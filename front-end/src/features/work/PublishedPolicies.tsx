import { Empty, Facts, When } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { getMe } from "@/lib/audit";
import { useData } from "@/lib/store";
import { ackOf, approvedOn, publishedPolicies } from "@/lib/me";
import { AckChip, openPolicyReader } from "@/components/kit/PolicyViewer";
import { ackStatusFor } from "@/services/policyReading";

/** Read-only approved versions + per-user acknowledgement. No edit or approve controls here by design. WS6: Read & acknowledge opens the policy
 *  viewer (the version, its owner and approval date); Acknowledge opens once the text has been read to its end, and the server records it only
 *  for the version it served to the person. A remark or a concern goes to the policy's owner. */
export default function PublishedPolicies() {
  useData();
  const L = useLayer();
  const user = getMe().name;
  const pubs = publishedPolicies();
  return (
    <section id="library" className="card" aria-labelledby="me-pub-h">
      <div className="c-head"><h2 id="me-pub-h">Published policies</h2><span className="sub r">Read only · approved versions</span></div>
      <div className="c-body">
        {pubs.length === 0 ? <Empty compact icon="policies" title="No policies are published yet" /> : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 10 }}>
            {pubs.map((p: { id: string; name: string; ver: string; owner: string }) => {
              const a = ackOf(user, p.id); const s = ackStatusFor(user, p.id);
              return (
                <div key={p.id} data-policy={p.id} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ fontWeight: 600 }}>{p.name}</div>
                  <Facts items={[["Version", p.ver], ["Owner", p.owner], ["Approved", <When key="ap" at={approvedOn(p.id)} />], ["Acknowledged", a ? <When key="ak" at={a.at} /> : null]]} />
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <AckChip s={s} />
                    {/* reading stays open after acknowledging: the text, a remark for the owner, and their answers */}
                    <button className={`btn sm ${a ? "btn-secondary" : "btn-primary"}`} onClick={() => openPolicyReader(L, p)} aria-label={a ? `Read ${p.name}` : `Read & acknowledge ${p.name}`}>{a ? "Read" : "Read & acknowledge"}</button>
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
