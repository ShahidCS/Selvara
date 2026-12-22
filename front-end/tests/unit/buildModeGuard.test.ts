import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

/* Environment separation (CONTROLS PIPE-10): the demonstration build never runs the production API, whatever variables its runtime is given.
   Vercel gives every preview in a project the same variables, so without this the demo preview would serve a working API on the staging
   database. The build mode is fixed when the app is built (next.config.js `env`), never read from the runtime. Synthetic values only. */
const FULL = {
  SUPABASE_URL: "https://project.example.test", SUPABASE_ANON_KEY: "anon-synthetic", SUPABASE_SERVICE_ROLE_KEY: "service-synthetic",
  SITE_URL: "https://staging.example.test", SERVER_SECRET: "s".repeat(40), DATABASE_URL: "postgres://app:synthetic@localhost:5432/selvara",
};
const saved = { ...process.env };
beforeEach(() => { vi.resetModules(); Object.assign(process.env, FULL); });
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); });

describe("the build-mode guard", () => {
  it("keeps the API off in a demonstration build even with every server variable present", async () => {
    delete process.env.SELVARA_BUILD_API_MODE; process.env.NEXT_PUBLIC_API_MODE = "http"; // a runtime value must not switch it on
    const { deps, productionBuild } = await import("@/server/env");
    expect(productionBuild()).toBe(false);
    expect(deps()).toBeNull();
  });
  it("keeps the API off when the build mode is mock", async () => {
    process.env.SELVARA_BUILD_API_MODE = "mock";
    const { deps } = await import("@/server/env");
    expect(deps()).toBeNull();
  });
  it("starts the API in a production build with its variables", async () => {
    process.env.SELVARA_BUILD_API_MODE = "http";
    const { deps } = await import("@/server/env");
    const d = deps(); expect(d).not.toBeNull();
    await d!.db?.close();
  });
  it("fixes the build mode at build time in next.config.js, from NEXT_PUBLIC_API_MODE, defaulting to the demonstration", () => {
    const cfg = fs.readFileSync(path.join(__dirname, "../../next.config.js"), "utf8");
    expect(cfg).toMatch(/env:\s*\{\s*SELVARA_BUILD_API_MODE:\s*process\.env\.NEXT_PUBLIC_API_MODE === "http" \? "http" : "mock"\s*\}/);
  });
  it("reads the build mode only through the literal process.env.SELVARA_BUILD_API_MODE (so the build can fix it)", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../src/server/env.ts"), "utf8");
    expect(src).toContain('process.env.SELVARA_BUILD_API_MODE === "http"');
  });
});
