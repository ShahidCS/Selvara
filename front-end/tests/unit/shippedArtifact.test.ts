import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/* The shipped-files check (.github/scripts/check-shipped-artifact.mjs) accepts a licence outside its list only through an approved,
   unexpired exception in the licence policy for that exact package (docs/security/EXCEPTIONS.md EX-10). Fixtures are synthetic. */
const SCRIPT = resolve(__dirname, "../../../.github/scripts/check-shipped-artifact.mjs");
const FN = "api/[...path].func";
let root = "";
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = ""; });

function fixture(pkgs: Record<string, string>, exceptions: { package: string; licenses: string[]; review_by: string }[]) {
  root = mkdtempSync(join(tmpdir(), "shipped-"));
  const map: Record<string, string> = {};
  for (const [name, license] of Object.entries(pkgs)) {
    const dir = join(root, "node_modules", name); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, license })); writeFileSync(join(dir, "index.js"), "module.exports = 1;\n");
    map[`node_modules/${name}/index.js`] = `node_modules/${name}/index.js`; map[`node_modules/${name}/package.json`] = `node_modules/${name}/package.json`;
  }
  const fnDir = join(root, ".vercel", "output", "functions", FN); mkdirSync(fnDir, { recursive: true });
  writeFileSync(join(fnDir, ".vc-config.json"), JSON.stringify({ filePathMap: map }));
  writeFileSync(join(root, "policy.json"), JSON.stringify({ exceptions: exceptions.map((e) => ({ ...e, reason: "test", owner: "@test-owner" })) }));
  return spawnSync(process.execPath, [SCRIPT, "--policy", join(root, "policy.json"), join(root, ".vercel", "output")], { encoding: "utf8" });
}
const FUTURE = "2999-01-01"; const PAST = "2000-01-01";

describe("the shipped-files check and approved licence exceptions", () => {
  it("passes a bundle of allowed licences", () => {
    const r = fixture({ "left-pad": "MIT", "tiny-lib": "ISC" }, []);
    expect(r.status, r.stderr).toBe(0); expect(r.stdout).toMatch(/permissive licences only/);
  });
  it("passes MIT AND Zlib for the package the exception names, and says so", () => {
    const r = fixture({ pako: "(MIT AND Zlib)" }, [{ package: "pako", licenses: ["Zlib"], review_by: FUTURE }]);
    expect(r.status, r.stderr).toBe(0); expect(r.stdout).toMatch(/approved exceptions: pako \(Zlib, review by 2999-01-01\)/);
  });
  it("refuses without an exception, for another package, or once the exception has expired", () => {
    expect(fixture({ pako: "(MIT AND Zlib)" }, []).stderr).toMatch(/pako has licence "\(MIT AND Zlib\)": Zlib is not one of .* no approved exception covers pako/);
    expect(fixture({ "other-zip": "Zlib" }, [{ package: "pako", licenses: ["Zlib"], review_by: FUTURE }]).status).toBe(1);
    expect(fixture({ pako: "(MIT AND Zlib)" }, [{ package: "pako", licenses: ["Zlib"], review_by: PAST }]).stderr).toMatch(/exception for pako \(Zlib\) expired on 2000-01-01/);
  });
  it("needs every part of AND, one part of OR, and refuses a mixed expression or a missing licence", () => {
    expect(fixture({ dual: "(MIT OR GPL-3.0)" }, []).status).toBe(0);
    expect(fixture({ both: "(MIT AND GPL-3.0)" }, []).status).toBe(1);
    expect(fixture({ mixed: "(MIT AND Zlib) OR Apache-2.0" }, [{ package: "mixed", licenses: ["Zlib"], review_by: FUTURE }]).stderr).toMatch(/mixing AND and OR/);
    expect(fixture({ none: "" }, []).status).toBe(1);
  });
  it("fails closed when the policy cannot be read", () => {
    const r = fixture({ "left-pad": "MIT" }, []); expect(r.status).toBe(0);
    rmSync(join(root, "policy.json"));
    const again = spawnSync(process.execPath, [SCRIPT, "--policy", join(root, "policy.json"), join(root, ".vercel", "output")], { encoding: "utf8" });
    expect(again.status).toBe(1); expect(again.stderr).toMatch(/licence policy missing or unreadable/);
  });
});
