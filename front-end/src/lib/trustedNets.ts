/* Trusted office networks (CONTROLS AUTH-07; SOD_MATRIX section 12): the rules the demonstration build and the server share (GAP-064).
   A company lists an exact IPv4 address or one /24 network; a different company admin approves it (team-network); removing is immediate.
   A trusted network only ever exempts that company's own members from the network block and the challenge step: accounts still lock and MFA
   still applies, and platform staff are never exempted. Pure: no storage, no browser. */

/** At most this many trusted networks per company (migration 0029 checks the same). */
export const TRUSTED_NETS_MAX = 20;
/** The office's name: 3 to 60 characters. */
export const TRUSTED_LABEL_MAX = 60;
const OCTET = "(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
/** "198.51.100.7" or "198.51.100.0/24": only exact addresses and /24 networks, to keep an entry from covering more than one office. Octets are
 *  written without leading zeros, as a client address is (so an entry always matches the address it names). */
export const NET_RE = new RegExp(`^${OCTET}\\.${OCTET}\\.${OCTET}\\.${OCTET}(\\/24)?$`);
export function validNet(v: string): boolean { const m = NET_RE.exec(String(v ?? "").trim()); return !!m && (!m[5] || m[4] === "0"); }
/** True when the trusted entry `net` covers the client address `ip`. */
export function netCovers(net: string, ip: string): boolean {
  return net.endsWith("/24") ? ip.startsWith(net.slice(0, net.lastIndexOf(".") + 1)) : net === ip;
}

/** Why a network cannot be requested (null: it can). `listed`: the company's networks, trusted or awaiting approval. */
export function trustedNetBlock(netIn: string, labelIn: string, listed: string[]): string | null {
  const net = String(netIn ?? "").trim(); const label = String(labelIn ?? "").trim();
  if (!validNet(net)) return "Enter one address (203.0.113.7) or one /24 network (203.0.113.0/24).";
  if (label.length < 3) return "Name the office or network.";
  if (label.length > TRUSTED_LABEL_MAX) return `Keep the office's name to ${TRUSTED_LABEL_MAX} characters.`;
  if ([...label].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) return "The office's name can't contain line breaks or control characters.";
  if (listed.includes(net)) return "That network is already listed.";
  if (listed.length >= TRUSTED_NETS_MAX) return `A company can trust at most ${TRUSTED_NETS_MAX} networks. Remove one first.`;
  return null;
}
