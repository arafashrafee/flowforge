import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ connection: vi.fn(), auth: vi.fn(), context: vi.fn(), user: vi.fn() }));
vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), connection: mocks.connection }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));
vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/server/auth-service", () => ({ findCurrentOrganizationContext: mocks.context, findUserById: mocks.user }));
import { getCurrentOrganizationContext, requireOrganizationMembership } from "@/lib/server/authorization";
import { getCurrentUser, requireUser } from "@/lib/server/session";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.connection.mockResolvedValue(undefined);
  mocks.auth.mockResolvedValue({ user: { id: "verified-user" } });
  mocks.context.mockResolvedValue(null);
  mocks.user.mockResolvedValue(null);
});

describe("Request-time auth boundaries", () => {
  for (const [name, read] of [["organization", getCurrentOrganizationContext], ["session", getCurrentUser]] as const) {
    it(`waits for a real request before ${name} Auth.js reads can generate CSRF randomness`, async () => {
      let release!: () => void;
      mocks.connection.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
      const pending = read();
      try { expect(mocks.auth).not.toHaveBeenCalled(); }
      finally { release(); await pending; }
      expect(mocks.auth).toHaveBeenCalledOnce();
    });
  }
  it("routes a missing live membership to recovery, never the JWT/login redirect cycle", async () => {
    await expect(requireOrganizationMembership()).rejects.toThrow("redirect:/workspace-unavailable");
  });
  it("routes a missing live session projection to recovery without inventing access", async () => {
    await expect(requireUser()).rejects.toThrow("redirect:/workspace-unavailable");
  });
});

vi.mock("@/app/actions/auth", () => ({ signOutAction: vi.fn() }));
import { render, screen } from "@testing-library/react";
import RecoveryPage from "@/app/(auth)/workspace-unavailable/page";

describe("Workspace recovery", () => {
  it("renders only generic recovery and a real sign-out form without creating memberships", async () => {
    const { container } = render(await RecoveryPage());
    expect(screen.getByRole("heading", { name: "No workspace access" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toHaveAttribute("type", "submit");
    expect(mocks.context).toHaveBeenCalledWith("verified-user");
    expect(container.textContent).not.toMatch(/verified-user|organizationId|claimToken|checkpoint/);
  });
  it("redirects anonymous identities to login", async () => {
    mocks.auth.mockResolvedValue(null);
    await expect(RecoveryPage()).rejects.toThrow("redirect:/login");
    expect(mocks.context).not.toHaveBeenCalled();
  });
  it("redirects valid live memberships back to the dashboard", async () => {
    mocks.context.mockResolvedValue({ userId: "verified-user", organizationId: "live-org", role: "MEMBER" });
    await expect(RecoveryPage()).rejects.toThrow("redirect:/");
  });
  it("does not convert database failures into access or disclose their details", async () => {
    mocks.context.mockRejectedValue(new Error("unavailable"));
    await expect(RecoveryPage()).rejects.toThrow("unavailable");
  });
});
