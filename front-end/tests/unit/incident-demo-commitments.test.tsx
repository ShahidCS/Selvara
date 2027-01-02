import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CommitmentsModule from "@/features/commitments/CommitmentsModule";
import { modAllowed } from "@/lib/rbac";
import { appStore } from "@/lib/store";

vi.mock("@/hooks/useLayer", () => ({ useLayer: () => ({}) })); // the shell's layers are not part of this markup

/* Commitments no longer runs an incident clock: it points to Incidents, for who can open it, and keeps its standard terms and its list. */
afterEach(() => appStore.set({ role: "admin" }));
it.each(["admin", "owner", "billing"])("%s: the way to Incidents only for who opens it", (role) => {
  appStore.set({ role }); const html = renderToStaticMarkup(createElement(CommitmentsModule));
  expect(html.includes('href="/ws/incidents"')).toBe(modAllowed(role, "ws", "incidents")); expect(html).not.toMatch(/Incident mode|Start incident/); expect(html).toContain("Standard terms");
});
