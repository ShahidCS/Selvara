import { DATA } from "./data";
import { custList, MFA_REQUESTS } from "./platform";
import { appStore } from "./store";
import { openIssues } from "./metrics";
import { scoped } from "@/services/audits";
import { myWorkCount } from "./approvalsWaiting";

/** Count badge next to a nav item (prototype: countFor). My Work is assigned plus approvals, from the same lists as My Work's tiles
 *  (lib/approvalsWaiting.ts); there is no fixed fallback. */
export function countFor(k: string, role: string = appStore.get().role): number {
  if (k === "work") return myWorkCount(role);
  if (k === "issues") return openIssues().length;
  if (k === "controls") return scoped("controls", DATA.controls).filter((c) => c.status === "Fail" || c.status === "Needs evidence").length;
  if (k === "billing") return custList().filter((c) => c.status === "Past due").length;
  if (k === "mfa") return MFA_REQUESTS.filter((r) => r.status === "Pending approval").length;
  return 0;
}
