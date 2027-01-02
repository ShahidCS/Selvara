import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StatusChip } from "@/components/ui";
import { DATA } from "@/lib/data";
import { appStore } from "@/lib/store";
import { DecisionsPage } from "@/features/incidents/components/DecisionsPage";
import { NoticeChip } from "@/features/incidents/components/parts";

vi.mock("@/hooks/useLayer", () => ({ useLayer: () => ({}) })); // the shell's layers are not part of this markup
vi.mock("next/router", () => ({ useRouter: () => ({ query: {}, asPath: "/ws/incidents/decisions", push: () => undefined }) }));

/* What the incident pages show where a browser journey would need hundreds of records. Synthetic records only. */
const decisions = DATA.incidentDecisions; afterEach(() => { DATA.incidentDecisions = decisions; appStore.set({ role: "admin" }); });
const page = (role: string) => { appStore.set({ role }); return renderToStaticMarkup(createElement(DecisionsPage)); };

it("the register offers older decisions also when this person may read none of the newest ones", () => {
  const one = decisions[0]; const at = Date.now();
  DATA.incidentDecisions = [...Array.from({ length: 400 }, (_, i) => ({ ...one, id: `INC-4.d${i + 1}`, incidentId: "INC-4", at: at - i })), ...decisions.map((d) => ({ ...d, at: at - 1000 }))]; // INC-4 is restricted
  const owner = page("owner"); expect(owner).toContain("Load older decisions"); expect(owner).toContain("Nothing to show yet"); expect(owner).not.toContain("INC-4");
  expect(page("admin")).toContain("Load older decisions");
  DATA.incidentDecisions = []; expect(page("owner")).not.toContain("Load older decisions");
});
it("a notice that was sent is done; a questionnaire that was sent still waits for its answer", () => {
  const cls = (el: Parameters<typeof renderToStaticMarkup>[0]) => /class="([^"]*chip[^"]*)"/.exec(renderToStaticMarkup(el))?.[1].split(" ");
  expect(cls(createElement(NoticeChip, { s: "Sent" }))).toContain("ok"); expect(cls(createElement(StatusChip, { s: "Sent" }))).not.toContain("ok");
});
