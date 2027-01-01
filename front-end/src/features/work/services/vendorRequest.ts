import { getMe, wsLog } from "@/lib/audit";
import { nowStamp } from "@/lib/format";
import { notifyDemo } from "@/lib/demoNotices";
import { VENDOR_REQS, VENDOR_REQS_DECIDED } from "@/lib/requests";
import { VENDOR_REQUESTS_PATH, vendorRequestNotice } from "@/lib/vendorRequests";
import { bumpData } from "@/lib/store";
import { viaApi } from "@/services/http";
import { eligibleApprovers } from "@/services/mfa";
import { wsPost } from "@/services/ws";

export interface VendorAsk { name: string; cat: string; crit: string; reason: string; data: boolean }
/** Asks for a new vendor. An admin or owner decides it in Vendors: each is told, and the person who asked follows it in My Work. */
export function requestVendor(q: VendorAsk) {
  return viaApi<{ id: string }>(() => {
    const me = getMe().name; const id = "VR-" + String(VENDOR_REQS.length + VENDOR_REQS_DECIDED.length + 4).padStart(2, "0");
    VENDOR_REQS.unshift({ id, name: q.name, cat: q.cat || "General", reason: q.reason, requester: me, data: q.data, crit: q.crit, at: nowStamp().slice(0, 10), status: "Pending" });
    for (const who of eligibleApprovers(["admin", "owner"], me)) notifyDemo(who, vendorRequestNotice({ name: q.name, crit: q.crit, requester: me }), VENDOR_REQUESTS_PATH);
    wsLog("vendor.requested", `${q.name} (${q.crit} tier)`, "Vendor"); bumpData(); return { id };
  }, () => wsPost<{ id: string }>("/ws/vendor-requests", q));
}
