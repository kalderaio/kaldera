import { afterEach, describe, expect, it, vi } from "vitest";
import { b64urlDecode, b64urlEncode, createPasskey, creationOptionsFromJSON, credentialToJSON, getPasskeyAssertion, PasskeyCancelled, requestOptionsFromJSON, webauthnSupported } from "./webauthn";

const bytes = (...b: number[]) => new Uint8Array(b);
const buf = (...b: number[]) => bytes(...b).buffer;

afterEach(() => vi.unstubAllGlobals());

describe("base64url", () => {
  it("round-trips every length without padding or + and /", () => {
    for (let n = 0; n < 40; n++) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 251) % 256);
      const text = b64urlEncode(data);
      expect(text).not.toMatch(/[+/=]/);
      expect([...b64urlDecode(text)]).toEqual([...data]);
    }
  });

  it("matches the known values", () => {
    expect(b64urlEncode(bytes(0xfb, 0xff))).toBe("-_8");
    expect([...b64urlDecode("-_8")]).toEqual([0xfb, 0xff]);
    expect(b64urlEncode(buf(1, 2, 3))).toBe("AQID");
  });

  it("encodes a view of part of a buffer", () => {
    const whole = bytes(9, 1, 2, 3, 9);
    expect(b64urlEncode(whole.subarray(1, 4))).toBe("AQID");
  });
});

describe("options from IAM's JSON (fallback without the browser's parsers)", () => {
  it("decodes the creation challenge, the user id and excluded credentials", () => {
    const o = creationOptionsFromJSON({
      challenge: "AQID",
      rp: { id: "console.obs.example", name: "Console" },
      user: { id: "BAU", name: "ana@obs", displayName: "Ana" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      excludeCredentials: [{ type: "public-key", id: "Bwg" }],
    });
    expect([...new Uint8Array(o.challenge as ArrayBuffer)]).toEqual([1, 2, 3]);
    expect([...new Uint8Array(o.user.id as ArrayBuffer)]).toEqual([4, 5]);
    expect(o.user.name).toBe("ana@obs");
    expect(o.rp.id).toBe("console.obs.example");
    expect([...new Uint8Array(o.excludeCredentials![0]!.id as ArrayBuffer)]).toEqual([7, 8]);
  });

  it("decodes the request challenge and allowed credentials", () => {
    const o = requestOptionsFromJSON({ challenge: "AQID", rpId: "console.obs.example", allowCredentials: [{ type: "public-key", id: "Bwg", transports: ["usb"] }], userVerification: "preferred" });
    expect([...new Uint8Array(o.challenge as ArrayBuffer)]).toEqual([1, 2, 3]);
    expect(o.allowCredentials![0]!.transports).toEqual(["usb"]);
    expect(o.userVerification).toBe("preferred");
  });

  it("uses the browser's parser when it has one", () => {
    const parse = vi.fn(() => ({ challenge: new ArrayBuffer(1) }));
    vi.stubGlobal("PublicKeyCredential", Object.assign(function PublicKeyCredential() {}, { parseRequestOptionsFromJSON: parse }));
    requestOptionsFromJSON({ challenge: "AQ" });
    expect(parse).toHaveBeenCalledWith({ challenge: "AQ" });
  });
});

describe("credentials to IAM's JSON", () => {
  it("uses the credential's own toJSON when present", () => {
    const own = { id: "x", type: "public-key", response: {} };
    expect(credentialToJSON({ toJSON: () => own } as unknown as PublicKeyCredential)).toBe(own);
  });

  it("encodes an assertion by hand", () => {
    const cred = {
      id: "AQID",
      rawId: buf(1, 2, 3),
      type: "public-key",
      authenticatorAttachment: "cross-platform",
      getClientExtensionResults: () => ({}),
      response: { clientDataJSON: buf(4), authenticatorData: buf(5), signature: buf(6), userHandle: buf(7) },
    } as unknown as PublicKeyCredential;
    expect(credentialToJSON(cred)).toEqual({
      id: "AQID",
      rawId: "AQID",
      type: "public-key",
      authenticatorAttachment: "cross-platform",
      clientExtensionResults: {},
      response: { clientDataJSON: "BA", authenticatorData: "BQ", signature: "Bg", userHandle: "Bw" },
    });
  });

  it("encodes an attestation by hand, with its transports and public key", () => {
    const cred = {
      id: "AQ",
      rawId: buf(1),
      type: "public-key",
      authenticatorAttachment: null,
      getClientExtensionResults: () => ({ credProps: { rk: true } }),
      response: { clientDataJSON: buf(4), attestationObject: buf(8), getTransports: () => ["internal", "hybrid"], getAuthenticatorData: () => buf(5), getPublicKey: () => buf(9), getPublicKeyAlgorithm: () => -7 },
    } as unknown as PublicKeyCredential;
    const j = credentialToJSON(cred) as { response: Record<string, unknown>; clientExtensionResults: unknown; authenticatorAttachment?: unknown };
    expect(j.response).toEqual({ clientDataJSON: "BA", attestationObject: "CA", transports: ["internal", "hybrid"], authenticatorData: "BQ", publicKey: "CQ", publicKeyAlgorithm: -7 });
    expect(j.clientExtensionResults).toEqual({ credProps: { rk: true } });
    expect(j.authenticatorAttachment).toBeUndefined();
  });
});

describe("the browser prompt", () => {
  const stubCredentials = (impl: { create?: () => Promise<unknown>; get?: () => Promise<unknown> }) => {
    vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
    vi.stubGlobal("navigator", { ...navigator, credentials: { create: impl.create ?? vi.fn(), get: impl.get ?? vi.fn() } });
  };

  it("is supported only with PublicKeyCredential and navigator.credentials", () => {
    expect(webauthnSupported()).toBe(false);
    stubCredentials({});
    expect(webauthnSupported()).toBe(true);
  });

  it("turns a closed prompt into PasskeyCancelled", async () => {
    stubCredentials({ get: () => Promise.reject(new DOMException("closed", "NotAllowedError")) });
    await expect(getPasskeyAssertion({ challenge: "AQ" })).rejects.toBeInstanceOf(PasskeyCancelled);
  });

  it("passes other failures on", async () => {
    stubCredentials({ create: () => Promise.reject(new DOMException("bad rp", "SecurityError")) });
    await expect(createPasskey({ challenge: "AQ", user: { id: "AQ" } })).rejects.toMatchObject({ name: "SecurityError" });
  });

  it("returns the created credential as JSON", async () => {
    const own = { id: "k1", type: "public-key", response: { attestationObject: "x" } };
    stubCredentials({ create: () => Promise.resolve({ toJSON: () => own }) });
    expect(await createPasskey({ challenge: "AQ", user: { id: "AQ" } })).toBe(own);
  });
});
