import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/* Paging phase 0: finds every `<receiver>.list(...)` call in the server's source (tests/unit/listGuard.test.ts), with the TypeScript parser
   (comments and strings never match), and names the kind it reads: a string literal, or a constant declared with a string literal in the same
   file or exported elsewhere in src. A kind given any other way is reported as "?" (the guard refuses it). */
export const SRC = path.resolve(__dirname, "../../src");
export interface ListCall { file: string; receiver: string; kind: string; line: number }

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out); else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}
const parse = (file: string) => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
/** `const NAME = "text"` declarations of a file, and `const NAME = OTHER` aliases (resolved by the caller). */
function constants(sf: ts.SourceFile, exportedOnly: boolean): { text: Map<string, string>; alias: Map<string, string> } {
  const text = new Map<string, string>(); const alias = new Map<string, string>();
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    const exported = !!st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (exportedOnly && !exported) continue;
    for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || !d.initializer) continue;
      if (ts.isStringLiteralLike(d.initializer)) text.set(d.name.text, d.initializer.text); else if (ts.isIdentifier(d.initializer)) alias.set(d.name.text, d.initializer.text);
    }
  }
  return { text, alias };
}

/** Every `.list(...)` call under `src/server` (store.ts, which defines them, excluded), file paths relative to `front-end/`. */
export function listCalls(): ListCall[] {
  const all = walk(SRC); const exported = new Map<string, string>(); const aliases = new Map<string, string>();
  for (const f of all) { const c = constants(parse(f), true); for (const [k, v] of c.text) if (!exported.has(k)) exported.set(k, v); for (const [k, v] of c.alias) if (!aliases.has(k)) aliases.set(k, v); }
  for (const [k, v] of aliases) if (!exported.has(k) && exported.has(v)) exported.set(k, exported.get(v)!); // one step: `export const A = B`
  const out: ListCall[] = [];
  for (const file of walk(path.join(SRC, "server"))) {
    if (file.endsWith(path.join("server", "ws", "store.ts"))) continue;
    const sf = parse(file); const local = constants(sf, false).text;
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "list") {
        const a = n.arguments[0];
        const kind = !a ? "?" : ts.isStringLiteralLike(a) ? a.text : ts.isIdentifier(a) ? local.get(a.text) ?? exported.get(a.text) ?? "?" : "?";
        out.push({ file: path.relative(path.resolve(SRC, ".."), file).split(path.sep).join("/"), receiver: n.expression.expression.getText(sf), kind, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}
