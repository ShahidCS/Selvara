/* Who asked for a four-eyes request and why, and each approver's name with their reason (lib/requestReason.ts). Text only: the server sends it. */
const line = { fontSize: "var(--type-caption-size)", margin: "2px 0 0", overflowWrap: "anywhere" } as const;

/** Nothing when the request has no reason. */
export const ReasonGiven = ({ by, reason }: { by: string; reason: string }) => (reason ? <p style={line}><span style={{ color: "var(--muted)" }}>Reason given by {by}:</span> {reason}</p> : null);

/** One line for each approval. An approval recorded without a reason shows the name alone. */
export function ApproverReasons({ votes, label = "Approved by" }: { votes: { by: string; reason?: string | null }[]; label?: string }) {
  return votes.length ? <>{votes.map((v, i) => <p key={i} style={line}><span style={{ color: "var(--muted)" }}>{label ? `${label} ` : ""}{v.by}{v.reason ? ":" : ""}</span>{v.reason ? ` ${v.reason}` : ""}</p>)}</> : null;
}
