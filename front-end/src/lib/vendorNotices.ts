/* Who is told when an assessment of a vendor is recorded, and in which words, shared by the server and the demonstration: the member who added
   the vendor, while they still manage vendors, else everyone who does (Company Admins and Process Owners). Never the person who recorded it. */

/** Findings of these severities are told to whoever manages the vendor; the others are read on its page. */
const TOLD_SEVERITIES: readonly string[] = ["Critical", "High"];
export const tellsFinding = (sev: string): boolean => TOLD_SEVERITIES.includes(sev);
/** The people told, by the same mark as `addedBy` (a user id on the server, a name in the demonstration). */
export function vendorManagersTold(addedBy: string | undefined, managers: readonly string[], actor: string, same: (a: string, b: string) => boolean = (a, b) => a === b): string[] {
  const owner = addedBy ? managers.find((m) => same(m, addedBy)) : undefined;
  return (owner ? [owner] : [...managers]).filter((m) => !same(m, actor));
}
export const findingNotice = (by: string, vendor: string, sev: string, title: string) => `${by} recorded a ${sev} finding for the vendor ${vendor}: ${title.slice(0, 120)}. Open the vendor to act on it.`;
export const reassessedNotice = (by: string, vendor: string, score: number, outcome: string) => `${by} recorded a reassessment of the vendor ${vendor}: score ${score}, ${outcome}. Open the vendor to read it.`;
export const vendorPath = (id: string) => `/ws/vendors/${encodeURIComponent(id)}`;
