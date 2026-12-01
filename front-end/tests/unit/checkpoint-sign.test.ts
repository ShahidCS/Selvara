import { describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, type KeyObject } from "node:crypto";
import { canonicalJson, checkpointLineText, lineReason, type CheckpointBody } from "@/lib/auditCheckpoint";
import { kidOf, publicKeysOf, signCheckpoint, signerOf, verifyCheckpoint } from "@/server/checkpoint";
import { compose } from "@/server/mail";

/* CONTROLS LOG-05: the checkpoint document, its canonical serialisation, the Ed25519 signature and the key handling (src/lib/auditCheckpoint.ts,
   src/server/checkpoint.ts). Every key is generated here, in memory, for the test; none is stored anywhere. */
const pemOf = (k: KeyObject, type: "pkcs8" | "spki") => k.export({ type, format: "pem" }).toString();
const A = generateKeyPairSync("ed25519"); const B = generateKeyPairSync("ed25519");
const ENV = "app.example.test";
const body = (kid: string): CheckpointBody => ({
  version: 1, kind: "selvara.audit.checkpoint", createdAt: "2027-01-15T08:00:00.000Z", environment: ENV, kid,
  heads: [{ scope: "platform", companyRef: "platform", n: 41, hash: "1".repeat(64) }, { scope: "7d4d5c8e-1f2a-4b3c-9d8e-0a1b2c3d4e5f", companyRef: "acme-eu", n: 7, hash: "2".repeat(64) }],
});
const keys = (...pems: KeyObject[]) => publicKeysOf(pems.map((k) => pemOf(k, "spki")).join("\n"));

describe("canonical JSON", () => {
  it("sorts keys at every level and has no whitespace", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: "x", y: null }], c: "é" } })).toBe('{"a":{"c":"é","d":[3,{"y":null,"z":"x"}]},"b":1}');
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
    expect(() => canonicalJson({ n: Number.NaN })).toThrow();
    expect(canonicalJson(body("0".repeat(16)))).toBe(canonicalJson(JSON.parse(JSON.stringify(body("0".repeat(16)), null, 2))));
  });
});

describe("keys", () => {
  it("the kid is the first 16 hex characters of the SHA-256 of the public key's SPKI DER", () => {
    const want = createHash("sha256").update(A.publicKey.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);
    expect(kidOf(A.publicKey)).toBe(want); expect(signerOf(pemOf(A.privateKey, "pkcs8"))!.kid).toBe(want);
  });
  it("reads a PEM kept on one line with \\n, several public keys, and refuses keys that are not Ed25519", () => {
    expect(signerOf(pemOf(A.privateKey, "pkcs8").replace(/\n/g, "\\n"))!.kid).toBe(kidOf(A.publicKey));
    expect([...keys(A.publicKey, B.publicKey).keys()]).toEqual([kidOf(A.publicKey), kidOf(B.publicKey)]);
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(signerOf(pemOf(rsa.privateKey, "pkcs8"))).toBeNull(); expect(signerOf("")).toBeNull(); expect(signerOf("not a key")).toBeNull();
    expect(publicKeysOf(pemOf(rsa.publicKey, "spki")).size).toBe(0);
  });
});

describe("signing and verifying", () => {
  const signed = signCheckpoint(body(kidOf(A.publicKey)), A.privateKey);
  it("signs the canonical body; the signature is base64url Ed25519 and verifies, as text or object", () => {
    expect(signed.signature).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(verifyCheckpoint(JSON.stringify(signed, null, 2), keys(A.publicKey), ENV)).toEqual({ ok: true, doc: signed });
    expect(verifyCheckpoint(signed, keys(A.publicKey), ENV).ok).toBe(true);
    const reordered = JSON.stringify({ signature: signed.signature, heads: signed.heads, kid: signed.kid, kind: signed.kind, environment: signed.environment, createdAt: signed.createdAt, version: 1 });
    expect(verifyCheckpoint(reordered, keys(A.publicKey), ENV).ok).toBe(true); // key order and whitespace do not matter
  });
  it("refuses a tampered document: any head, the time, a removed line", () => {
    const tamper = (f: (x: typeof signed) => unknown) => verifyCheckpoint(JSON.stringify(f(structuredClone(signed))), keys(A.publicKey), ENV);
    expect(tamper((x) => { x.heads[1].hash = "3".repeat(64); return x; })).toEqual({ ok: false, reason: "bad-signature", kid: signed.kid });
    expect(tamper((x) => { x.heads[0].n = 40; return x; })).toMatchObject({ ok: false, reason: "bad-signature" });
    expect(tamper((x) => { x.heads[1].companyRef = "globex-eu"; return x; })).toMatchObject({ ok: false, reason: "bad-signature" });
    expect(tamper((x) => ({ ...x, createdAt: "2027-01-16T08:00:00.000Z" }))).toMatchObject({ ok: false, reason: "bad-signature" });
    expect(tamper((x) => ({ ...x, heads: x.heads.slice(1) }))).toMatchObject({ ok: false, reason: "bad-signature" });
    expect(tamper((x) => ({ ...x, signature: x.signature.slice(0, 10) + (x.signature[10] === "A" ? "B" : "A") + x.signature.slice(11) }))).toMatchObject({ ok: false, reason: "bad-signature" });
    // a second spelling of the same signature bytes (the last character's unused bits) is not accepted either
    const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"; // the last character holds 2 bits; +1 sets an unused one
    expect(tamper((x) => ({ ...x, signature: x.signature.slice(0, 85) + B64[B64.indexOf(x.signature[85]) + 1] }))).toMatchObject({ ok: false, reason: "malformed" });
  });
  it("refuses an unknown key, a missing configuration, another environment and anything malformed", () => {
    expect(verifyCheckpoint(signed, keys(B.publicKey), ENV)).toEqual({ ok: false, reason: "unknown-key", kid: signed.kid });
    expect(verifyCheckpoint(signed, new Map(), ENV)).toMatchObject({ ok: false, reason: "not-configured" });
    expect(verifyCheckpoint(signCheckpoint({ ...body(kidOf(A.publicKey)), environment: "staging.example.test" }, A.privateKey), keys(A.publicKey), ENV)).toMatchObject({ ok: false, reason: "other-environment" });
    for (const bad of ["", "{", "[]", "null", JSON.stringify({ ...signed, version: 2 }), JSON.stringify({ ...signed, extra: true }), JSON.stringify({ ...signed, heads: [{ ...signed.heads[0], n: 0 }] }),
      JSON.stringify({ ...signed, heads: [{ ...signed.heads[0], hash: "XYZ" }] }), JSON.stringify({ ...signed, signature: "short" })]) {
      expect(verifyCheckpoint(bad, keys(A.publicKey), ENV)).toMatchObject({ ok: false, reason: "malformed" });
    }
  });
  it("after a rotation both keys verify their own checkpoints; neither verifies the other's signature under its kid", () => {
    const newer = signCheckpoint(body(kidOf(B.publicKey)), B.privateKey); const both = keys(B.publicKey, A.publicKey);
    expect(verifyCheckpoint(signed, both, ENV).ok).toBe(true); expect(verifyCheckpoint(newer, both, ENV).ok).toBe(true);
    expect(verifyCheckpoint({ ...newer, kid: signed.kid }, both, ENV)).toMatchObject({ ok: false, reason: "bad-signature" });
  });
});

describe("what a line's result means", () => {
  it("names each result, and a head whose earlier entries changed is broken", () => {
    expect(lineReason({ reason: "ok" }, null, 7)).toBe("ok"); expect(lineReason({ reason: "ok" }, 8, 7)).toBe("ok"); // a problem after the head is not this head's
    expect(lineReason({ reason: "ok" }, 3, 7)).toBe("broken-before"); expect(lineReason({ reason: "hash-differs" }, 3, 7)).toBe("hash-differs");
    expect(checkpointLineText({ n: 7, reason: "no-chain", companyStatus: "Closed" }).label).toBe("Deleted");
    expect(checkpointLineText({ n: 7, reason: "no-chain", companyStatus: null }).label).toBe("Missing");
    expect(checkpointLineText({ n: 7, reason: "beyond-head" }).label).toBe("Beyond head");
  });
});

describe("the email copy", () => {
  it("carries the signed JSON in the body, escaped in HTML", () => {
    const json = JSON.stringify(signCheckpoint(body(kidOf(A.publicKey)), A.privateKey), null, 2);
    const m = compose("audit-vault@platform.example.test", { t: "audit-checkpoint", date: "2027-01-15", scopes: 2, kid: kidOf(A.publicKey), json });
    expect(m.subject).toBe("Selvara audit checkpoint 2027-01-15"); expect(m.text).toContain(json);
    expect(m.html).toContain("&quot;selvara.audit.checkpoint&quot;"); expect(m.html).not.toContain('"selvara.audit.checkpoint"');
  });
});
