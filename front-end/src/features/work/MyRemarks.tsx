import Link from "next/link";
import { Empty, Icon } from "@/components/ui";
import { useLayer } from "@/hooks/useLayer";
import { useApp, useData } from "@/lib/store";
import { modAllowed } from "@/lib/rbac";
import { publishedPolicies } from "@/lib/me";
import { FeedbackItem, openFeedbackReply, openPolicyReader } from "@/components/kit/PolicyViewer";
import { myFeedback } from "@/services/policyReading";

/** WS6: the person's own remarks and concerns on policies (both builds): the policy and version each was written on, its status and time, the
 *  owner's answers, a link back to the policy, and a reply. Only the writer and the policy's owner see them. */
export default function MyRemarks() {
  useData(); const role = useApp((s) => s.role); const L = useLayer();
  const list = myFeedback(); const page = modAllowed(role, "ws", "policies");
  return (
    <div className="card" style={{ flex: "1 1 420px" }} data-testid="my-remarks" data-tour="work-remarks">
      <div className="c-head"><h2>My remarks</h2><span className="sub">Remarks and concerns you sent to policy owners</span></div>
      <div className="c-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {list.length === 0 ? <Empty compact icon="policies" title="No remarks yet">Open a published policy to add a remark for its owner, or raise a concern.</Empty> : list.map((f) => {
          const live = publishedPolicies().some((p: { id: string }) => p.id === f.policyId);
          return (
            <FeedbackItem key={f.id} f={f} head={<>{f.policyName} · v{f.ver}</>} action={
              <div className="btngrp" style={{ marginTop: 4 }}>
                {page ? <Link className="btn btn-ghost sm" href={`/ws/policies/${encodeURIComponent(f.policyId)}`}><Icon name="policies" />Open policy</Link>
                  : live ? <button className="btn btn-ghost sm" onClick={() => openPolicyReader(L, { id: f.policyId, name: f.policyName })}><Icon name="policies" />Read the policy</button> : null}
                <button className="btn btn-ghost sm" onClick={() => openFeedbackReply(L, f, false)} aria-label={`Reply about ${f.policyName}`}><Icon name="message" />Reply</button>
              </div>
            } />
          );
        })}
      </div>
    </div>
  );
}
