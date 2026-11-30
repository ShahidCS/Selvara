import { toB64u } from "@/lib/webauthn";

/* A synthetic authenticator for the server tests: an ECDSA P-256 key made with WebCrypto that returns exactly what a browser returns for a
   passkey (registration client data, and assertions with authenticator data, client data and a DER signature). Nothing here is a real key. */
const enc = new TextEncoder();
const sha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));
export function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (v: Uint8Array) => { let i = 0; while (i < v.length - 1 && v[i] === 0) i++; v = v.slice(i); return v[0] & 0x80 ? Uint8Array.from([0, ...v]) : v; };
  const r = int(raw.slice(0, 32)); const s = int(raw.slice(32));
  return Uint8Array.from([0x30, r.length + s.length + 4, 0x02, r.length, ...r, 0x02, s.length, ...s]);
}
export interface Assertion { id: string; authenticatorData: string; clientDataJSON: string; signature: string }
export interface TestKey {
  id: string;
  register(challenge: string): { id: string; publicKey: string; clientDataJSON: string };
  /** `flags` 0x05 = user present and verified (the default); 0x01 = present only. */
  assert(challenge: string, o?: { origin?: string; rp?: string; flags?: number; type?: string; counter?: number }): Promise<Assertion>;
}
export async function testAuthenticator(rpId: string, origin: string): Promise<TestKey> {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey));
  let counter = 0; const id = toB64u(crypto.getRandomValues(new Uint8Array(16)));
  return {
    id,
    register: (challenge) => ({ id, publicKey: toB64u(spki), clientDataJSON: toB64u(enc.encode(JSON.stringify({ type: "webauthn.create", challenge, origin }))) }),
    async assert(challenge, o = {}) {
      counter = o.counter ?? counter + 1;
      const ad = new Uint8Array(37); ad.set(await sha(enc.encode(o.rp ?? rpId))); ad[32] = o.flags ?? 0x05;
      ad[33] = (counter >>> 24) & 255; ad[34] = (counter >>> 16) & 255; ad[35] = (counter >>> 8) & 255; ad[36] = counter & 255;
      const cd = enc.encode(JSON.stringify({ type: o.type ?? "webauthn.get", challenge, origin: o.origin ?? origin }));
      const data = new Uint8Array(ad.length + 32); data.set(ad); data.set(await sha(cd), ad.length);
      const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, kp.privateKey, data as BufferSource));
      return { id, authenticatorData: toB64u(ad), clientDataJSON: toB64u(cd), signature: toB64u(rawToDer(sig)) };
    },
  };
}
