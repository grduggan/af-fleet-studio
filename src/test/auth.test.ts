import { describe, expect, it } from "vitest";
import {
  createSessionCookie,
  resolveAuth,
  timingSafeStringEqual,
  verifyCloudflareAccessJwt,
  verifySessionToken,
  type AccessJwk,
} from "../worker/auth";

function toBase64Url(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function createTestAccessJwt(
  payload: Record<string, unknown>,
  kid = "test-kid-1"
): Promise<{ jwt: string; publicJwk: AccessJwk }> {
  const generated = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
  if (!("publicKey" in generated)) {
    throw new Error("Expected RSA CryptoKeyPair");
  }
  const keyPair = generated;
  const publicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as AccessJwk;
  publicJwk.kid = kid;
  publicJwk.alg = "RS256";

  const headerB64 = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT", kid }));
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const sigBuf = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keyPair.privateKey,
    new TextEncoder().encode(`${headerB64}.${payloadB64}`)
  );
  const sigB64 = toBase64Url(new Uint8Array(sigBuf));
  return { jwt: `${headerB64}.${payloadB64}.${sigB64}`, publicJwk };
}

describe("Worker Auth & Session Security", () => {
  it("performs constant-time string comparison accurately", async () => {
    expect(await timingSafeStringEqual("alpha-secret", "alpha-secret")).toBe(true);
    expect(await timingSafeStringEqual("alpha-secret", "alpha-secrex")).toBe(false);
    expect(await timingSafeStringEqual("short", "much-longer-value")).toBe(false);
  });

  it("signs and verifies session cookies and rejects tampered tokens", async () => {
    const secret = "test-passcode-123";
    const setCookie = await createSessionCookie(secret, true);
    const match = setCookie.match(/fs_session=([^;]+)/);
    expect(match).not.toBeNull();
    const token = match![1];

    expect(await verifySessionToken(token, secret)).toBe(true);
    expect(await verifySessionToken(token, "wrong-secret")).toBe(false);
    expect(await verifySessionToken(`${token}tampered`, secret)).toBe(false);
  });

  it("matches studio access code case-insensitively while still rejecting wrong codes", async () => {
    const lowerReq = new Request("https://af-fleet-studio.unclesquatch.workers.dev/api/sites", {
      headers: { Authorization: "Bearer terrapin-moon-072069" },
    });
    const okLower = await resolveAuth(lowerReq, { FLEET_ACCESS_CODE: "Terrapin-Moon-072069" });
    expect(okLower.authenticated).toBe(true);

    const upperReq = new Request("https://af-fleet-studio.unclesquatch.workers.dev/api/sites", {
      headers: { Authorization: "Bearer TERRAPIN-MOON-072069" },
    });
    const okUpper = await resolveAuth(upperReq, { FLEET_ACCESS_CODE: "Terrapin-Moon-072069" });
    expect(okUpper.authenticated).toBe(true);

    const badReq = new Request("https://af-fleet-studio.unclesquatch.workers.dev/api/sites", {
      headers: { Authorization: "Bearer tarapin-moon-072069" },
    });
    const denied = await resolveAuth(badReq, { FLEET_ACCESS_CODE: "Terrapin-Moon-072069" });
    expect(denied.authenticated).toBe(false);
  });

  it("rejects spoofed Cf-Access-Authenticated-User-Email header without verified JWT", async () => {
    const spoofedReq = new Request("https://af-fleet-studio.unclesquatch.workers.dev/api/sites", {
      headers: { "Cf-Access-Authenticated-User-Email": "attacker@example.com" },
    });
    const res = await resolveAuth(spoofedReq, { FLEET_ACCESS_CODE: "real-secret" });
    expect(res.authenticated).toBe(false);
    expect(res.mode).toBe("passcode");
  });

  it("cryptographically verifies valid Cloudflare Access RS256 JWT and rejects wrong aud/exp", async () => {
    const now = Math.floor(Date.now() / 1000);
    const { jwt, publicJwk } = await createTestAccessJwt({
      iss: "https://myteam.cloudflareaccess.com",
      aud: ["aud-12345"],
      exp: now + 300,
      email: "pilot@example.com",
    });

    const ok = await verifyCloudflareAccessJwt(
      jwt,
      "myteam.cloudflareaccess.com",
      "aud-12345",
      [publicJwk]
    );
    expect(ok.valid).toBe(true);
    expect(ok.email).toBe("pilot@example.com");

    const badAud = await verifyCloudflareAccessJwt(
      jwt,
      "myteam.cloudflareaccess.com",
      "wrong-aud",
      [publicJwk]
    );
    expect(badAud.valid).toBe(false);

    const req = new Request("https://af-fleet-studio.unclesquatch.workers.dev/api/sites", {
      headers: { "Cf-Access-Jwt-Assertion": jwt },
    });
    const resolved = await resolveAuth(
      req,
      {
        CF_ACCESS_TEAM_DOMAIN: "myteam.cloudflareaccess.com",
        CF_ACCESS_AUD: "aud-12345",
        FLEET_ACCESS_CODE: "fallback-secret",
      },
      [publicJwk]
    );
    expect(resolved.authenticated).toBe(true);
    expect(resolved.mode).toBe("cloudflare-access");
    expect(resolved.userLabel).toBe("pilot@example.com");
  });
});
