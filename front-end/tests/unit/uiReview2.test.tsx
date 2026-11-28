/* Second UI review (docs/architecture/UI_REVIEW_2.md), approved actions: kit-level contracts. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
import { FormMessage, PageLoadError, PageSkeleton, SelectList, optionElements } from "@/components/ui";

const noop = () => {};
const Scale = () => <>{[1, 2, 3].map((n) => <option key={n} value={n}>{n} · Level {n}</option>)}</>;

describe("A4: the shared dropdown reads option components (C2-34)", () => {
  it("expands a fragment-returning option component, plain options and nested fragments", () => {
    const els = optionElements(<><option value="">Choose</option><Scale /><><option value="x">X</option></></>);
    expect(els.map((e) => String(e.props.value))).toEqual(["", "1", "2", "3", "x"]);
  });
  it("renders every option of <ScaleOpts />, so Add risk can choose a score", () => {
    const m = html(<SelectList id="lk" value="2" onChange={noop}><Scale /></SelectList>);
    expect(m).toContain("2 · Level 2"); expect(m).not.toContain(">—<");
  });
  it("skips class components and non-elements", () => {
    expect(optionElements([null, false, "text", 3])).toEqual([]);
  });
});

describe("A4: a form error keeps its icon inline with the message (A2-22)", () => {
  it("uses the shared form-msg row style and is announced", () => {
    const m = html(<FormMessage id="e1">Title is required.</FormMessage>);
    expect(m).toContain('role="alert"'); expect(m).toContain("form-msg err"); expect(m).toContain("<svg"); expect(m).not.toContain("flex-direction:column");
  });
});

describe("A1: page loading and failure states", () => {
  it("the page skeleton is a busy live region with a name", () => {
    const m = html(<PageSkeleton />);
    expect(m).toContain('aria-busy="true"'); expect(m).toContain("Loading this page"); expect(m.match(/sk-row/g)?.length).toBe(6);
  });
  it("a failed page says so and offers Retry; a slow one is a status, not an alert", () => {
    const f = html(<PageLoadError onRetry={noop} />);
    expect(f).toContain('role="alert"'); expect(f).toContain("This page didn’t load"); expect(f).toContain("Check your connection and try again."); expect(f).toContain(">Retry<");
    const s = html(<PageLoadError onRetry={noop} slow />);
    expect(s).toContain('role="status"'); expect(s).toContain("taking longer than usual");
  });
});
