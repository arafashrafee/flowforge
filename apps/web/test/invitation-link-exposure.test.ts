import { describe, expect, it } from "vitest";

import { isLocalInvitationDevelopmentMode } from "@/lib/server/invitations";

describe("invitation link exposure", () => {
  it("does not expose links in production", () => {
    expect(isLocalInvitationDevelopmentMode({ NODE_ENV: "production" })).toBe(false);
  });

  it("does not expose links in production when the dev flag is enabled", () => {
    expect(
      isLocalInvitationDevelopmentMode({
        NODE_ENV: "production",
        FLOWFORGE_DEV_INVITE_LINKS: "true",
      }),
    ).toBe(false);
  });

  it("exposes links in local development", () => {
    expect(isLocalInvitationDevelopmentMode({ NODE_ENV: "development" })).toBe(true);
  });

  it("exposes links in tests", () => {
    expect(isLocalInvitationDevelopmentMode({ NODE_ENV: "test" })).toBe(true);
  });

  it("does not expose links for preview/staging by default", () => {
    expect(
      isLocalInvitationDevelopmentMode({
        NODE_ENV: "production",
        FLOWFORGE_DEV_INVITE_LINKS: "true",
      }),
    ).toBe(false);
  });
});
