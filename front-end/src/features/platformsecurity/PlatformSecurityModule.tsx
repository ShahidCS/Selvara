import { Empty, Page } from "@/components/ui";
import { API_ON, modAllowed } from "@/lib/rbac";
import { ServerElevationBanner, useServerElevation } from "@/components/kit/admin/ServerElevation";
import { ApiBlocks } from "./ApiBlocks";
import { ApiErasures } from "./ApiErasures";
import { ApiCredentialStorage } from "./ApiCredentialStorage";
import { ApiJobs } from "./ApiJobs";
import { ApiPurge } from "./ApiPurge";
import { CspReports } from "./CspReports";
import { useApp } from "@/lib/store";
import { ElevateGateBanner } from "@/components/kit/admin/ElevateGate";
import { PlatformSecurity } from "./PlatformSecurity";
import { BlockedAddresses } from "./BlockedAddresses";

/** Board 8.G7: sign-in blocks (lifted only by an elevated super admin) and the read-only platform security rules. Deny by default for roles without the module. */
export default function PlatformSecurityModule() {
  const role = useApp((s) => s.role);
  if (!modAllowed(role, "admin", "security")) return <Page mod="security"><Empty icon="shieldcheck" title="Not available">Your role cannot view this page.</Empty></Page>;
  return (
    <Page mod="security" sub={API_ON ? "Sign-in blocking, blocked content and the platform security rules" : "Sign-in blocking and the platform security rules"}>
      <div className="scroll" style={{ flex: "1 1 auto" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14, paddingRight: 2 }}>
          {API_ON ? <ApiSection /> : <><ElevateGateBanner /><BlockedAddresses /></>}
          {API_ON ? <ApiJobs /> : null}
          <PlatformSecurity />
        </div>
      </div>
    </Page>
  );
}

/** Production: the server's elevation state and its sign-in blocks. */
function ApiSection() { const s = useServerElevation(); return <><ServerElevationBanner s={s} /><ApiBlocks s={s} /><ApiErasures s={s} /><ApiPurge s={s} /><ApiCredentialStorage /><CspReports /></>; }
