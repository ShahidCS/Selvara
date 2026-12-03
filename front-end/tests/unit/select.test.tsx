import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup as html } from "react-dom/server";
import { Select } from "@/components/ui";

/* WS8 (owner decision D11): the kit's one native select. Its markup contract (a real <select> that keeps every prop, the kit's chevron hidden
   from assistive technology, the wrapper that owns the size), and a guard: no other file renders a bare <select>. The geometry (the text box
   ends before the chevron, the ellipsis, the centring) is measured in the browser by e2e/select.spec.ts. Synthetic values only. */
const noop = () => {};

describe("Select markup", () => {
  it("is a native select that keeps its props, with the chevron hidden from assistive technology", () => {
    const m = html(
      <Select id="dg-to" value="b" onChange={noop} aria-describedby="dg-help" aria-invalid required name="to">
        <option value="a">Casey Morgan</option><option value="b">Owen Hart</option>
      </Select>,
    );
    expect(m).toMatch(/^<span class="sel">/);
    expect(m).toMatch(/<select[^>]*id="dg-to"/); expect(m).toMatch(/<select[^>]*class="select"/);
    for (const a of ['aria-describedby="dg-help"', 'aria-invalid="true"', "required", 'name="to"']) expect(m).toContain(a);
    expect(m).toMatch(/<option value="b" selected="">Owen Hart<\/option>/);
    expect(m).toMatch(/<svg class="sel-chev"[^>]*aria-hidden="true"[^>]*focusable="false"/);
    expect(m.indexOf("<select")).toBeLessThan(m.indexOf("<svg")); // the chevron follows the field (the CSS draws it over the gutter)
  });
  it("disabled, an extra class and the field's own style stay on the select", () => {
    const m = html(<Select id="x" value="" onChange={noop} disabled className="wide" style={{ height: "2.75rem" }}><option value="">None</option></Select>);
    expect(m).toMatch(/<select[^>]*disabled=""/); expect(m).toMatch(/<select[^>]*class="select wide"/); expect(m).toMatch(/<select[^>]*style="height:2.75rem"/);
  });
  it("compact and inline are classes of the wrapper; boxStyle sizes the wrapper, not the select", () => {
    const m = html(<Select aria-label="Rows per page" compact inline boxStyle={{ flex: "1 1 220px" }} value={25} onChange={noop}><option value={25}>25</option></Select>);
    expect(m).toMatch(/^<span class="sel sel-sm sel-inline" style="flex:1 1 220px">/);
    expect(m).toMatch(/<select[^>]*aria-label="Rows per page"/); expect(m).not.toMatch(/<select[^>]*style=/);
  });
});

/** Every .tsx under src except the component itself. */
function sources(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) sources(p, out); else if (p.endsWith(".tsx")) out.push(p);
  }
  return out;
}
describe("guard: every native select is the kit's Select", () => {
  it("no file under src renders a bare <select> (use Select from @/components/ui; SelectList in dialogs)", () => {
    const root = join(__dirname, "../..");
    const bare = sources(join(root, "src")).filter((f) => !f.endsWith(join("components", "ui", "Select.tsx")))
      .flatMap((f) => readFileSync(f, "utf8").split("\n").flatMap((l, i) => (/<select(\s+[\w{-]|>\s*[{<]|>\s*$)/.test(l) ? [`${relative(root, f)}:${i + 1}`] : [])));
    expect(bare).toEqual([]);
  });
});
