import { describe, expect, it } from "vitest";

import { clientIpFromHeader } from "@/lib/server/rate-limit";

describe("trusted proxy rate-limit identity", () => {
  it("ignores spoofed headers when a trusted proxy is not present", () => {
    expect(clientIpFromHeader("10.0.0.1", "10.0.0.2", false)).toBe("unknown");
  });

  it("uses forwarding headers with an explicit trusted proxy", () => {
    expect(clientIpFromHeader("10.0.0.1, 10.0.0.2", undefined, true)).toBe("10.0.0.1");
  });

  it("does not use forwarding headers when trust is explicitly disabled", () => {
    expect(clientIpFromHeader("10.0.0.1", undefined, false)).toBe("unknown");
  });

  it("uses direct real-ip when a trusted proxy supplies it", () => {
    expect(clientIpFromHeader(undefined, "10.0.0.9", true)).toBe("10.0.0.9");
  });
});
