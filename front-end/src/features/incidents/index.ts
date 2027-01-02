/* Public API of the incidents feature. Other code imports from here, never from a deeper path (enforced by ESLint). */
export { default as IncidentsModule } from "./IncidentsModule";
/* My Work opens these for people without the module: the report form and the page of one incident */
export { IncidentPage } from "./components/IncidentPage";
export { ReportIncidentPage } from "./components/ReportIncidentPage";
