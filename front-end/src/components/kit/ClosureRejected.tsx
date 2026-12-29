import { Icon } from "@/components/ui";
import { formatDay } from "@/lib/format";
import type { ClosureRejection } from "@/lib/rulesWs";

/** The last refusal of an issue's closure, with the whole reason: on the issue's page and in its owner's My Work, until closure is proposed again. */
export function ClosureRejected({ r }: { r: ClosureRejection }) {
  return (
    <div className="banner warn" data-testid="closure-rejected" style={{ display: "flex", gap: 10, alignItems: "flex-start", marginBottom: 12 }}>
      <Icon name="alert" />
      <div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}><strong>Closure rejected.</strong> {r.by} on {formatDay(r.at)}: {r.note}</div>
    </div>
  );
}
