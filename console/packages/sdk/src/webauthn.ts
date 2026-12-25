/**
 * Passkeys (WebAuthn) in the browser. IAM sends options and expects credentials as JSON with base64url binary
 * fields; the browser's own parse/toJSON are used where they exist, else the same conversion is done here.
 */

type Json = Record<string, unknown>;

export function b64urlEncode(data: ArrayBuffer | ArrayBufferView): string {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(text: string): Uint8Array<ArrayBuffer> {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Whether this browser can create and use passkeys at all (a secure context with WebAuthn). */
export function webauthnSupported(): boolean {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && typeof navigator.credentials?.create === "function";
}

type Static = typeof PublicKeyCredential & {
  parseCreationOptionsFromJSON?: (o: Json) => PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON?: (o: Json) => PublicKeyCredentialRequestOptions;
};

const native = (): Static | null => (typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" ? (window.PublicKeyCredential as Static) : null);

const descriptors = (list: unknown) =>
  Array.isArray(list) ? list.map((c: Json) => ({ ...c, id: b64urlDecode(String(c.id)) }) as unknown as PublicKeyCredentialDescriptor) : undefined;

export function creationOptionsFromJSON(o: Json): PublicKeyCredentialCreationOptions {
  const parse = native()?.parseCreationOptionsFromJSON;
  if (parse) return parse(o);
  const user = o.user as Json;
  return {
    ...(o as object),
    challenge: b64urlDecode(String(o.challenge)),
    user: { ...(user as object), id: b64urlDecode(String(user.id)) },
    excludeCredentials: descriptors(o.excludeCredentials),
  } as unknown as PublicKeyCredentialCreationOptions;
}

export function requestOptionsFromJSON(o: Json): PublicKeyCredentialRequestOptions {
  const parse = native()?.parseRequestOptionsFromJSON;
  if (parse) return parse(o);
  return { ...(o as object), challenge: b64urlDecode(String(o.challenge)), allowCredentials: descriptors(o.allowCredentials) } as unknown as PublicKeyCredentialRequestOptions;
}

type Cred = PublicKeyCredential;

export function credentialToJSON(cred: Cred): Json {
  const own = (cred as { toJSON?: () => unknown }).toJSON;
  if (typeof own === "function") return own.call(cred) as Json;
  const r = cred.response as AuthenticatorAttestationResponse & AuthenticatorAssertionResponse;
  const response: Json = { clientDataJSON: b64urlEncode(r.clientDataJSON) };
  if ("attestationObject" in r && r.attestationObject) {
    response.attestationObject = b64urlEncode(r.attestationObject);
    if (typeof r.getTransports === "function") response.transports = r.getTransports();
    if (typeof r.getAuthenticatorData === "function") response.authenticatorData = b64urlEncode(r.getAuthenticatorData());
    const key = typeof r.getPublicKey === "function" ? r.getPublicKey() : null;
    if (key) response.publicKey = b64urlEncode(key);
    if (typeof r.getPublicKeyAlgorithm === "function") response.publicKeyAlgorithm = r.getPublicKeyAlgorithm();
  } else {
    response.authenticatorData = b64urlEncode(r.authenticatorData);
    response.signature = b64urlEncode(r.signature);
    if (r.userHandle) response.userHandle = b64urlEncode(r.userHandle);
  }
  return {
    id: cred.id,
    rawId: b64urlEncode(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults?.() ?? {},
    response,
  };
}

/** The person closed the browser's passkey prompt, or it timed out. */
export class PasskeyCancelled extends Error {
  constructor() {
    super("passkey cancelled");
    this.name = "PasskeyCancelled";
  }
}

async function ask<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError")) throw new PasskeyCancelled();
    throw e;
  }
}

/** Creates a passkey from IAM's creation options and returns it as JSON for IAM. */
export async function createPasskey(publicKey: Json): Promise<Json> {
  const cred = await ask(() => navigator.credentials.create({ publicKey: creationOptionsFromJSON(publicKey) }));
  if (!cred) throw new PasskeyCancelled();
  return credentialToJSON(cred as Cred);
}

/** Signs IAM's challenge with a passkey and returns the assertion as JSON for IAM. */
export async function getPasskeyAssertion(publicKey: Json): Promise<Json> {
  const cred = await ask(() => navigator.credentials.get({ publicKey: requestOptionsFromJSON(publicKey) }));
  if (!cred) throw new PasskeyCancelled();
  return credentialToJSON(cred as Cred);
}
