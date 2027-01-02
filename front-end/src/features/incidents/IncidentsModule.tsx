import { Empty, Page } from "@/components/ui";
import { INC_ID } from "@/lib/incidents";
import { useRoute } from "@/lib/route";
import { DecisionsPage } from "./components/DecisionsPage";
import { IncidentList } from "./components/IncidentList";
import { IncidentPage, type Back } from "./components/IncidentPage";
import { ReportIncidentPage } from "./components/ReportIncidentPage";
import { RulesPage } from "./components/RulesPage";

const BACK: Back = { href: "/ws/incidents", label: "Incidents" };
/** `/ws/incidents` is the list; `/new`, `/rules`, `/decisions` and `/INC-n` are pages. */
export default function IncidentsModule() {
  const { param } = useRoute();
  if (!param) return <IncidentList />;
  if (param === "new") return <ReportIncidentPage back={BACK} from="module" />;
  if (param === "rules") return <RulesPage />;
  if (param === "decisions") return <DecisionsPage />;
  if (INC_ID.test(param)) return <IncidentPage key={param} id={param} back={BACK} />;
  return <Page title="Page not found" back={BACK}><Empty icon="alert" title="No such page">There is nothing at this address in Incidents.</Empty></Page>;
}
