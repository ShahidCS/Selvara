import type { ReactNode } from "react";
import { Icon } from "@/components/ui";

/** Two answers to one question: the one saved meanwhile and the person's own unsaved one (lib/answerRevisions.ts). Nothing is replaced until
 *  they choose. `name`: the question as the screen calls it ("G1", "question 3"). */
export function AnswerConflict({ name, saved, mine, onSaved, onMine }: { name: string; saved: ReactNode; mine: ReactNode; onSaved: () => void; onMine: () => void }) {
  const text = { overflowWrap: "anywhere", whiteSpace: "pre-wrap" } as const;
  return (
    <div role="group" aria-label={`Two answers to ${name}`} data-conflict style={{ display: "flex", flexDirection: "column", gap: 10, margin: "8px 0", padding: "10px 12px", border: "1px solid var(--line)", borderRadius: 10, background: "var(--surface-2)" }}>
      <p role="alert" className="t-body-sm" style={{ margin: 0, display: "flex", gap: 6, alignItems: "flex-start", color: "var(--warn-ink)" }}><Icon name="alert" /><span>This answer changed while you were working on it. Your answer is not saved. Choose which one to keep.</span></p>
      <dl className="t-body-sm" style={{ margin: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))", gap: 12 }}>
        <div><dt className="t-label-md">Saved answer</dt><dd style={{ margin: "4px 0 8px", ...text }}>{saved}</dd><button type="button" className="btn btn-secondary sm" aria-label={`Keep the saved answer to ${name}`} onClick={onSaved}>Keep the saved answer</button></div>
        <div><dt className="t-label-md">Your answer</dt><dd style={{ margin: "4px 0 8px", ...text }}>{mine}</dd><button type="button" className="btn btn-secondary sm" aria-label={`Use my answer to ${name}`} onClick={onMine}>Use my answer</button></div>
      </dl>
    </div>
  );
}
