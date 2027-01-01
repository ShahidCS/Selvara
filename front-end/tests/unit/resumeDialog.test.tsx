import { expect, it, vi } from "vitest";
vi.mock("next/router", () => ({ useRouter: () => ({ asPath: "/ws/team" }) }));
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LayerProvider, type LayerApi } from "@/components/shell/LayerProvider";
import { openResume } from "@/features/team/suspend";

it("the dialog to resume a member ends the recorded reason with one full stop", () => {
  const text = (reason: string) => { let node: ReactElement | null = null; openResume({ openModal: (_t: string, x: ReactElement) => { node = x; } } as unknown as LayerApi, { id: "p1", name: "Robin Vale", reason }); return renderToStaticMarkup(<LayerProvider>{node}</LayerProvider>); };
  for (const reason of ["Laptop lost on a trip", "Laptop lost on a trip."]) expect(text(reason)).toContain("Suspended for: Laptop lost on a trip. They can sign in again");
});
