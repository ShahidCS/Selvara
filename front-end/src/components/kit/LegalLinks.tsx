import { LEGAL_LINKS } from "@/lib/legalLinks";

/** Selvara's legal links (lib/legalLinks.ts). Nothing at all while the list is empty. */
export function LegalLinks({ links = LEGAL_LINKS }: { links?: { label: string; href: string }[] }) {
  if (!links.length) return null;
  return <nav aria-label="Legal" style={{ display: "flex", flexWrap: "wrap", gap: 16, fontSize: "var(--type-body-sm-size)" }}>{links.map((l) => <a key={l.href} href={l.href}>{l.label}</a>)}</nav>;
}
