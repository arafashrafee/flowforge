// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  createClientIpResolver,
  getRequestClientIp,
  runWithClientIp,
} from "@/lib/server/client-ip.mjs";

describe("auth client IP trust boundary", () => {
  it("uses distinct socket addresses in direct mode and ignores forged headers", () => {
    const resolve = createClientIpResolver({ TRUST_PROXY: "false" });
    const headers = {
      "x-forwarded-for": "203.0.113.99",
      "x-real-ip": "203.0.113.98",
      "x-flowforge-client-ip": "203.0.113.97",
    };
    expect(resolve("192.0.2.1", headers)).toBe("192.0.2.1");
    expect(resolve("192.0.2.2", headers)).toBe("192.0.2.2");
    expect(resolve(undefined, headers)).toBeNull();
  });

  it("takes one validated client address from an allowlisted proxy", () => {
    const resolve = createClientIpResolver({
      TRUST_PROXY: "true",
      TRUSTED_PROXY_IPS: "192.0.2.10, 2001:db8::10",
    });
    for (const proxy of ["::ffff:192.0.2.10", "2001:0DB8::10"]) {
      expect(resolve(proxy, {
        "x-forwarded-for": "203.0.113.99, 198.51.100.8",
        "x-flowforge-client-ip": "198.51.100.8",
      })).toBe("198.51.100.8");
      expect(resolve(proxy, {
        "x-forwarded-for": "203.0.113.98",
        "x-flowforge-client-ip": "198.51.100.9",
      })).toBe("198.51.100.9");
    }
    expect(resolve("192.0.2.11", { "x-flowforge-client-ip": "198.51.100.8" })).toBeNull();
  });

  it("rejects missing, malformed, and duplicate proxy identity headers", () => {
    const resolve = createClientIpResolver({
      TRUST_PROXY: "true",
      TRUSTED_PROXY_IPS: "192.0.2.10",
    });
    expect(resolve("192.0.2.10", { "x-forwarded-for": "198.51.100.8" })).toBeNull();
    for (const ip of ["unknown", "192.0.2.1:443", "192.0.2.1, 192.0.2.2", "fe80::1%en0"]) {
      expect(resolve("192.0.2.10", { "x-flowforge-client-ip": ip })).toBeNull();
    }
    expect(resolve("192.0.2.10", { "x-flowforge-client-ip": ["192.0.2.1", "192.0.2.2"] })).toBeNull();
  });

  it("rejects invalid configuration and normalizes equivalent addresses", () => {
    expect(() => createClientIpResolver({ TRUST_PROXY: "yes" })).toThrow();
    expect(() => createClientIpResolver({ TRUST_PROXY: "true" })).toThrow();
    expect(() => createClientIpResolver({
      TRUST_PROXY: "true", TRUSTED_PROXY_IPS: "192.0.2.0/24",
    })).toThrow();
    const resolve = createClientIpResolver({});
    expect(resolve("0:0:0:0:0:FFFF:c000:0201", {})).toBe("192.0.2.1");
    expect(resolve("2001:0DB8:0:0::1", {})).toBe("2001:db8::1");
  });

  it("keeps identities isolated across concurrent requests and fails closed without context", async () => {
    const identities = await Promise.all(["192.0.2.1", "192.0.2.2"].map((ip) =>
      runWithClientIp(ip, async () => {
        await Promise.resolve();
        return getRequestClientIp();
      }),
    ));
    expect(identities).toEqual(["192.0.2.1", "192.0.2.2"]);
    expect(() => getRequestClientIp()).toThrow();
  });
});
