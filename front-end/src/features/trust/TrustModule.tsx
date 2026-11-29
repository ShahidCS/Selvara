import { useLayer } from "@/hooks/useLayer";
import { modAllowed } from "@/lib/rbac";
import { useGo, useRoute } from "@/lib/route";
import { useApp, useData } from "@/lib/store";
import TrustAdmin from "./TrustAdmin";
import TrustPublic from "./TrustPublic";

/** Trust Center (source REND.trust + trustCanManage, lines 3326-3442). */
export default function TrustModule() {
  useData();
  const L = useLayer();
  const go = useGo();
  const role = useApp((s) => s.role);
  const { param } = useRoute();
  const manage = modAllowed(role, "ws", "trust") && ["super", "admin", "owner"].includes(role.replace(/2$/, ""));
  /* External visitors always see the public page. Internal roles preview it at its own address (D2-23): /ws/trust/preview, so browser Back
     returns to the admin view and entering the module again always opens the admin view (the preview is no longer kept in module state). */
  const showPublic = role === "viewer" || role === "vendor" || param === "preview";
  if (showPublic) return <TrustPublic L={L} manage={manage} back={() => go("/ws/trust")} />;
  return <TrustAdmin L={L} setPublic={() => go("/ws/trust/preview")} />;
}
