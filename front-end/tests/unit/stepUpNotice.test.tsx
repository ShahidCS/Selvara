import { describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { StepUpForm, StepUpNotice, APPROVE_STEP_UP_COPY } from "@/components/kit/StepUpPrompt";

/* BP-029: "Confirm it's you" can be cancelled from the screen whatever state it is in, not only with Escape. */
const Foot = ({ children }: { children: ReactNode }) => <div>{children}</div>;
type El = ReactElement<{ children?: ReactNode; onClick?: () => void }>;
/** The buttons and links of the notice, by their text. */
function controls(n: ReactNode, out = new Map<string, () => void>()) {
  if (Array.isArray(n)) n.forEach((x) => controls(x, out));
  else if (n && typeof n === "object" && "props" in n) { const e = n as El; if (e.props.onClick) out.set(String(e.props.children), e.props.onClick); else controls(e.props.children, out); }
  return out;
}
describe("the confirmation before it can be given", () => {
  it.each([["loading", ["Cancel"]], ["failed", ["Cancel", "Try again"]], ["no-factor", ["Cancel", "Go to Your account › Security"]]] as const)("%s can be cancelled", (state, names) => {
    const cancel = vi.fn(); const again = vi.fn(); const el = StepUpNotice({ state, text: "What happened", cancel, again, Foot });
    const c = controls(el); expect([...c.keys()]).toEqual(names); expect(html(el)).toContain("What happened");
    c.get("Cancel")!(); expect(cancel).toHaveBeenCalledTimes(1); expect(again).not.toHaveBeenCalled();
    if (state === "failed") { c.get("Try again")!(); expect(again).toHaveBeenCalledTimes(1); }
  });
  it("the form shows it while it loads", () => {
    const out = html(<StepUpForm purpose="approve:r-1" copy={APPROVE_STEP_UP_COPY} done={() => undefined} gone={() => undefined} Foot={Foot} />);
    expect(out).toContain('role="status"'); expect(out).toMatch(/<button[^>]*>Cancel</);
  });
});
