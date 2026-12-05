/* GAP-083 (Low batch 3b): the platform evidence package's audit entry (`evidence.package.generated`). The server writes it (server/admin.ts)
   and the Admin Console's packages list reads it back (features/adminlog/ApiAdminViews.tsx): one format, in one place. The log entry is the
   package's register, so it names every digest in full. */
export interface PackageEntry { id: string; entries: number; from: string; to: string; ropaActivities: number; entriesSha256: string; ropaSha256: string; chain: string }
export const packageEntryText = (p: PackageEntry) =>
  `${p.id}: ${p.entries} entries, ${p.from} to ${p.to} (UTC), RoPA ${p.ropaActivities} activities; entries SHA-256 ${p.entriesSha256}; RoPA SHA-256 ${p.ropaSha256}; chain ${p.chain}`;
const ENTRY = /^(PEXP-\d{12}-[0-9A-F]{6}): (\d{1,9}) entries, (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2}) \(UTC\), RoPA (\d{1,4}) activities; entries SHA-256 ([0-9a-f]{64}); RoPA SHA-256 ([0-9a-f]{64}); chain (.{1,200})$/;
/** The entry's fields, or null when the text is not in this form (shown as written instead). */
export function parsePackageEntry(text: string): PackageEntry | null {
  const m = ENTRY.exec(text); if (!m) return null;
  return { id: m[1], entries: Number(m[2]), from: m[3], to: m[4], ropaActivities: Number(m[5]), entriesSha256: m[6], ropaSha256: m[7], chain: m[8] };
}
