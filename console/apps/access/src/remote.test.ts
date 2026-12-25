import { describe, expect, it } from "vitest";
import { sessionIssuedAt, type RemoteGrant } from "@openkaldera/sdk";
import { checkPublicKey, grantLanes, grantMinutes, grantState, keyName, signInTooOld, sshCommand, timeLeft } from "./remote";

const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEVoQh+I1EjDzNK40DdQOXbEMzghbY5POwbOMUNq0DpS ops@laptop";
const NOW = Date.parse("2026-11-29T12:00:00Z");
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const grant = (over: Partial<RemoteGrant>): RemoteGrant => ({
  name: "//access.openkaldera.org/grants/ag-1", id: "ag-1", subject: "ana@x", target: "platform-servers", reason: "disk swap", fingerprint: "SHA256:x", serial: "01", key_id: "ana@x ag-1",
  principal: "kaladmin", issued_at: at(-30), expires_at: at(30), revoked_at: null, revoked_by: "", ...over,
});

describe("public key check", () => {
  it("accepts one Ed25519 line, with or without a comment", () => {
    expect(checkPublicKey(KEY)).toBe("ok");
    expect(checkPublicKey(`  ${KEY.split(" ").slice(0, 2).join(" ")}\n`)).toBe("ok");
  });
  it("names what is wrong", () => {
    expect(checkPublicKey("  ")).toBe("empty");
    expect(checkPublicKey("-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEA\n-----END OPENSSH PRIVATE KEY-----")).toBe("private");
    expect(checkPublicKey("ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7 me")).toBe("notEd25519");
    expect(checkPublicKey("ecdsa-sha2-nistp256 AAAAE2VjZHNh me")).toBe("notEd25519");
    expect(checkPublicKey(`${KEY}\n${KEY}`)).toBe("multiple");
    expect(checkPublicKey("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHjX")).toBe("malformed");
    expect(checkPublicKey("hello world")).toBe("malformed");
  });
});

describe("formatting", () => {
  it("names the certificate after the key file", () => {
    expect(keyName("id_ed25519.pub")).toBe("id_ed25519");
    expect(keyName("C:\\Users\\ana\\.ssh\\work key.PUB")).toBe("workkey");
    expect(keyName("")).toBe("id_ed25519");
    expect(keyName(null)).toBe("id_ed25519");
  });
  it("builds the ssh command for that key", () => {
    expect(sshCommand("kaladmin", "core-1.lan", "work")).toBe("ssh -i ~/.ssh/work -o CertificateFile=~/.ssh/work-cert.pub kaladmin@core-1.lan");
  });
  it("reads when the sign-in token was issued", () => {
    const body = btoa(JSON.stringify({ sub: "a", iat: 1_764_400_000 })).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    expect(sessionIssuedAt(`${body}.sig`)).toBe(1_764_400_000_000);
    expect(sessionIssuedAt("dev-admin-0000")).toBeNull();
    expect(sessionIssuedAt("!!.x")).toBeNull();
    expect(sessionIssuedAt(null)).toBeNull();
    expect(signInTooOld(NOW - 14.5 * 60_000, 15, NOW)).toBe(true);
    expect(signInTooOld(NOW - 5 * 60_000, 15, NOW)).toBe(false);
    expect(signInTooOld(null, 15, NOW)).toBe(false);
  });
});

describe("grant state and time left", () => {
  it("is revoked, active or expired", () => {
    expect(grantState(grant({}), NOW)).toBe("active");
    expect(grantState(grant({ expires_at: at(-1) }), NOW)).toBe("expired");
    expect(grantState(grant({ revoked_at: at(-5) }), NOW)).toBe("revoked");
  });
  it("gives the time and the share left", () => {
    expect(timeLeft(grant({}), NOW)).toEqual({ seconds: 1800, fraction: 0.5 });
    expect(timeLeft(grant({ expires_at: at(-5) }), NOW)).toEqual({ seconds: 0, fraction: 0 });
    expect(grantMinutes(grant({}))).toBe(60);
  });
});

describe("timeline", () => {
  const from = NOW - 7 * 86_400_000;
  const grants = [
    grant({ id: "a", subject: "ana@x", issued_at: at(-30), expires_at: at(30) }),
    grant({ id: "b", subject: "budi@x", issued_at: at(-600), expires_at: at(-540), revoked_at: at(-570), revoked_by: "ana@x" }),
    grant({ id: "c", subject: "ana@x", issued_at: at(-3000), expires_at: at(-2940) }),
    grant({ id: "old", subject: "citra@x", issued_at: at(-8 * 1440), expires_at: at(-8 * 1440 + 60) }),
  ];
  it("puts one lane per person, the most recent first, each grant a segment, revoked ones stopped at revocation", () => {
    const lanes = grantLanes(grants, from, (g) => g.id);
    expect(lanes.map((l) => l.key)).toEqual(["ana@x", "budi@x"]);
    expect(lanes[0]!.segments.map((s) => s.label)).toEqual(["c", "a"]);
    expect(lanes[1]!.segments[0]).toEqual({ start: Date.parse(at(-600)), end: Date.parse(at(-570)), status: "stopped", label: "b" });
    expect(lanes[0]!.segments[1]!.status).toBe("ok");
  });
});
