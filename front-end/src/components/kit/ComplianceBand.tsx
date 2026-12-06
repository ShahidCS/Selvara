/* Compliance status bands (owner decision 2026-12-06): Compliant 85% and above, Largely compliant 75 to 84, Partially compliant 65 to 74,
   Non-compliant 50 to 64, Critically non-compliant under 50. The bands themselves live in lib/frameworks (FW_BANDS, fwBand, fwBandLabel); these
   two pieces show them as an icon and a word in the band's ink, so the colour never carries the status alone. Used by Frameworks, the Overview
   and Reports. */
import { Icon } from "@/components/ui";
import { FW_BANDS, fwBandOf } from "@/lib/frameworks";

/** The band of one percentage: icon and label in the band's ink. */
export function ComplianceBand({ p }: { p: number }) {
  const b = fwBandOf(p);
  return <span className="fw-band" style={{ color: b.ink }}><Icon name={b.icon} />{b.label}</span>;
}

/** The key for a chart whose bars are coloured by band: each band's icon, label and range. */
export function ComplianceBandLegend() {
  return (
    <ul className="legend row" aria-label="Compliance status bands">
      {FW_BANDS.map((b) => <li key={b.label}><span className="fw-band-ico" style={{ color: b.ink }}><Icon name={b.icon} /></span>{b.label} <span className="legend-p">{b.range}</span></li>)}
    </ul>
  );
}
