import { Chip, Empty } from "@/components/ui";
import { answersOf, type QAnswer } from "@/features/questionnaires/services/questionnaires";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Where an answer came from, in words and an icon (never colour alone). */
const SourceChip = ({ x }: { x: QAnswer }) => !x.a.trim() ? <Chip cls="bad" icon="alert">No answer yet</Chip>
  : x.verified ? <Chip cls="ok" icon="check">Verified library answer</Chip> : <Chip cls="warn" icon="clock">Unverified library answer</Chip>;

/** Every answered question with its full answer and source, as the author and the reviewer see it before it is sent (D2-27). Full text, not a
 *  table: a reviewer must be able to read each answer, and table cells cut text to one line. */
export function QuestionnaireAnswers({ q }: { q: any }) {
  const list = answersOf(q);
  if (list === null) return <p className="field help" style={{ margin: 0 }}>This workspace does not keep the answers question by question yet, so they cannot be shown here.</p>;
  if (!list.length) return <Empty compact icon="questionnaires" title="No questions answered yet" />;
  return (
    <ol style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label={`Answers, ${q.name}`}>
      {list.map((x) => (
        <li key={x.n} style={{ padding: "10px 0", borderTop: x.n === list[0].n ? undefined : "1px solid var(--line)" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
            <span className="num" style={{ color: "var(--muted)", fontSize: ".75rem" }}>Q{x.n}</span>
            <span className="strong" style={{ flex: "1 1 240px", minWidth: 0 }}>{x.q}</span>
            <SourceChip x={x} />
          </div>
          <p style={{ margin: "4px 0 0", whiteSpace: "pre-wrap", lineHeight: 1.55, maxWidth: "75ch" }}>{x.a.trim() || "No answer has been drafted for this question."}</p>
        </li>
      ))}
    </ol>
  );
}
