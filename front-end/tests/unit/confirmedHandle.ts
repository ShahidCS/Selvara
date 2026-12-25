/* BP-029: the server's `handle` for tests about something else, called by a person who confirms it is them whenever a privileged approval, or a
   role or duty change, asks: the refusal names its purpose, a token for exactly that purpose is made as POST me/step-up would, and the same
   change is sent once more (what services/http.ts does in the browser). The refusals themselves are tested in bpPeopleStepUp.test.ts. */
import { COOKIE, handle as serve, type Req, type Res } from "@/server/core";
import { sha256Hex } from "@/server/crypto";
import { STEP_UP } from "@/server/stepup";
import type { Deps } from "@/server/types";
import { STEP_UP_REQUIRED } from "@/lib/exportPolicy";

let n = 0;
export async function mintStepUp(d: Deps, cookie: string, purpose: string): Promise<string> {
  const sid = await sha256Hex(cookie); const s = await d.store.sessionByHash(sid); const token = `test-step-up-token-${++n}`;
  await d.store.kvSet(STEP_UP.NS, await sha256Hex(token), { sid, userId: s?.userId, purpose, exp: d.now() + 60_000, method: "totp" }, 60_000);
  return token;
}
export async function handle(d: Deps, r: Req): Promise<Res> {
  const out = await serve(d, r); const b = out.body as { code?: string; purpose?: string } | undefined;
  if (out.status !== 403 || b?.code !== STEP_UP_REQUIRED || !b.purpose || r.body.stepUp) return out;
  return serve(d, { ...r, body: { ...r.body, stepUp: await mintStepUp(d, r.cookies[COOKIE], b.purpose) } });
}
