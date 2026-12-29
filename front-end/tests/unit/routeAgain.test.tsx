import { beforeEach, describe, expect, it, vi } from "vitest";
const router = vi.hoisted(() => ({ asPath: "/ws/risk/RK-03", push: vi.fn(async () => true) }));
vi.mock("next/router", () => ({ useRouter: () => router }));
import { renderToStaticMarkup as html } from "react-dom/server";
import { useGo, useRouteAgain } from "@/lib/route";

/* A notice links to a record. The page may already be at that address while the person looks at something else on it: the link then shows the
   record again, so the views that follow the address follow `useRouteAgain` too. */
type Seen = (go: (p: string) => void, again: number) => void;
function Probe({ seen }: { seen: Seen }) { seen(useGo(), useRouteAgain()); return null; }
let go: (p: string) => void; let again = 0;
const show = () => html(<Probe seen={(g, n) => { go = g; again = n; }} />);
beforeEach(() => { router.push.mockClear(); });

describe("opening a link", () => {
  it("another address is a navigation", () => {
    show(); const at = again; go("/ws/risk/RK-04"); show();
    expect(router.push).toHaveBeenCalledWith("/ws/risk/RK-04"); expect(again).toBe(at);
  });
  it("the address one is on is shown again, without a second history entry", () => {
    show(); const at = again; go("/ws/risk/RK-03"); show(); expect(again).toBe(at + 1);
    go("#/ws/risk/RK-03"); show(); expect(again).toBe(at + 2); expect(router.push).not.toHaveBeenCalled();
  });
});
