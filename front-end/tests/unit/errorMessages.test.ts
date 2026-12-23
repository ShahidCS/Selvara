import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

/* Status is never colour alone (docs/architecture/DESIGN_SYSTEM.md; WCAG 2.2, 1.4.1 Use of Color): an error message carries an alert icon
   with its text. The shared form is
     <p className="errmsg" role="alert"><Icon name="alert" /><span>{message}</span></p>
   This test refuses an alert in the error colour that has no icon, and an `errmsg` without one. */
const SRC = path.resolve(__dirname, "../../src");
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const rel = (f: string) => path.relative(SRC, f).split(path.sep).join("/");
/* An opening tag, with JSX expressions in its attributes (two levels of braces are enough for style={{ ... }}). */
const TAG = /<([a-z][a-z0-9]*)\b((?:[^>{]|\{(?:[^{}]|\{[^{}]*\})*\})*?)>/g;

describe("error messages carry an icon, not colour alone", () => {
  it("no alert in the error colour, and no errmsg, is without an icon", () => {
    const bad: string[] = [];
    for (const f of walk(SRC).filter((f) => f.endsWith(".tsx"))) {
      const t = fs.readFileSync(f, "utf8");
      for (const m of t.matchAll(TAG)) {
        const [tag, el, attrs] = m;
        const redAlert = /role="alert"/.test(attrs) && /color: "var\(--bad-ink\)"/.test(attrs);
        const errmsg = /className=(?:"[^"]*\berrmsg\b[^"]*"|\{`[^`]*\berrmsg\b[^`]*`\})/.test(attrs);
        if (!redAlert && !errmsg) continue;
        const start = m.index! + tag.length;
        const end = t.indexOf(`</${el}>`, start);
        if (!/<Icon\b/.test(t.slice(start, end < 0 ? start + 400 : end))) bad.push(`${rel(f)}:${t.slice(0, m.index).split("\n").length}`);
      }
    }
    expect(bad, "give the message an icon: <p className=\"errmsg\" role=\"alert\"><Icon name=\"alert\" /><span>...</span></p>").toEqual([]);
  });

  it("the shared style lays the icon beside the text and hides an empty message", () => {
    const css = fs.readFileSync(path.join(SRC, "styles/portal.css"), "utf8");
    expect(css).toMatch(/\.errmsg,\.field\.help\.errmsg,\.field \.help\.errmsg\{[^}]*color:var\(--bad-ink\)[^}]*display:flex;flex-direction:row/);
    expect(css).toMatch(/\.errmsg:has\(>span:empty\)\{display:none!important\}/);
  });
});
