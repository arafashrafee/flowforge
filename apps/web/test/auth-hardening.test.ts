import { describe, expect, it } from "vitest";

import { appUrl, AppOriginError, getAppOrigin, isAllowedRequestHost } from "@/lib/server/app-origin";
import { authTokenDigest, isWellFormedAuthToken } from "@/lib/server/auth-tokens";
import { buildPasswordResetEmail, buildVerificationEmail } from "@/lib/server/email/auth-emails";

describe("canonical app origin", () => {
  it("uses AUTH_URL's origin and drops any path", () => {
    expect(getAppOrigin({ NODE_ENV: "production", AUTH_URL: "https://app.example.com/some/path" }))
      .toBe("https://app.example.com");
  });

  it("refuses to run production without AUTH_URL", () => {
    expect(() => getAppOrigin({ NODE_ENV: "production" })).toThrow(AppOriginError);
  });

  it("refuses plain http except on loopback", () => {
    expect(() => getAppOrigin({ NODE_ENV: "production", AUTH_URL: "http://app.example.com" })).toThrow(AppOriginError);
    expect(getAppOrigin({ NODE_ENV: "production", AUTH_URL: "http://127.0.0.1:3100" })).toBe("http://127.0.0.1:3100");
  });

  it("refuses credentials embedded in AUTH_URL", () => {
    expect(() => getAppOrigin({ AUTH_URL: "https://user:pass@app.example.com" })).toThrow(AppOriginError);
  });

  it("falls back to localhost only outside production", () => {
    expect(getAppOrigin({ NODE_ENV: "development" })).toBe("http://localhost:3000");
  });

  it("encodes token parameters into links", () => {
    expect(appUrl("/reset-password", { token: "a+b&c" }, { AUTH_URL: "https://app.example.com" }))
      .toBe("https://app.example.com/reset-password?token=a%2Bb%26c");
  });
});

describe("Host header pinning", () => {
  const prod = { NODE_ENV: "production", AUTH_URL: "https://app.example.com" };

  it("accepts only the canonical host in production", () => {
    expect(isAllowedRequestHost("app.example.com", prod)).toBe(true);
    expect(isAllowedRequestHost("APP.example.com", prod)).toBe(true);
    expect(isAllowedRequestHost("evil.example.net", prod)).toBe(false);
    expect(isAllowedRequestHost("app.example.com:8443", prod)).toBe(false);
    expect(isAllowedRequestHost(null, prod)).toBe(false);
  });

  it("does not restrict development or tests", () => {
    expect(isAllowedRequestHost("anything.local", { NODE_ENV: "development", AUTH_URL: "https://app.example.com" })).toBe(true);
    expect(isAllowedRequestHost("anything.local", { NODE_ENV: "test" })).toBe(true);
  });
});

describe("auth token format", () => {
  const sample = `ffpr_${"A".repeat(43)}`;

  it("checks prefix per purpose", () => {
    expect(isWellFormedAuthToken(sample, "PASSWORD_RESET")).toBe(true);
    expect(isWellFormedAuthToken(sample, "EMAIL_VERIFICATION")).toBe(false);
    expect(isWellFormedAuthToken(`ffev_${"A".repeat(43)}`, "EMAIL_VERIFICATION")).toBe(true);
  });

  it("rejects malformed values without throwing", () => {
    for (const value of [undefined, null, 42, "", "ffpr_short", `${sample}x`, `ffpr_${"!".repeat(43)}`]) {
      expect(isWellFormedAuthToken(value, "PASSWORD_RESET")).toBe(false);
    }
  });

  it("stores a SHA-256 hex digest, never the token", () => {
    const digest = authTokenDigest(sample);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toContain(sample);
  });
});

describe("auth emails", () => {
  it("escapes the link in HTML and keeps it intact in text", () => {
    const url = 'https://app.example.com/reset-password?token=x"><script>';
    const email = buildPasswordResetEmail({ resetUrl: url });
    expect(email.html).not.toContain('"><script>');
    expect(email.html).toContain("&quot;&gt;&lt;script&gt;");
    expect(email.text).toContain(url);
    expect(email.subject).toBe("Reset your FlowForge password");
  });

  it("states expiry in both templates", () => {
    expect(buildPasswordResetEmail({ resetUrl: "https://a.example/r" }).text).toContain("30 minutes");
    expect(buildVerificationEmail({ verifyUrl: "https://a.example/v" }).text).toContain("24 hours");
  });
});
