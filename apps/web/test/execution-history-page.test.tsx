import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), list: vi.fn() }));
vi.mock("@/lib/server/authorization", () => ({ requireOrganizationPermission: mocks.authorize }));
vi.mock("@/lib/server/repositories/workflow-executions", () => ({
  listWorkflowExecutionsForOrganization: mocks.list,
  InvalidExecutionHistoryCursor: class extends Error {},
}));
import Page from "@/app/(dashboard)/executions/page";
import { InvalidExecutionHistoryCursor } from "@/lib/server/repositories/workflow-executions";

beforeEach(() => {
  mocks.authorize.mockReset().mockResolvedValue({ organizationId: "verified-org", role: "MEMBER" });
  mocks.list.mockReset().mockResolvedValue({ executions: [], nextCursor: null });
});

describe("Execution history request boundary", () => {
  it("requires workflow:read and obtains the organization from live authorization", async () => {
    render(await Page({ searchParams: Promise.resolve({}) }));
    expect(mocks.authorize).toHaveBeenCalledWith("workflow:read");
    expect(mocks.list).toHaveBeenCalledWith("verified-org", { status: "all", limit: 25 });
    expect(screen.getByText("No executions found")).toBeInTheDocument();
  });
  it("does not query data when authorization rejects", async () => {
    mocks.authorize.mockRejectedValue(new Error("redirect"));
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect");
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it("rejects invalid query input before querying history", async () => {
    render(await Page({ searchParams: Promise.resolve({ status: ["FAILED", "RUNNING"] }) }));
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid history filters or cursor");
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it("reports an invalid tenant-bound cursor without leaking details", async () => {
    mocks.list.mockRejectedValue(new InvalidExecutionHistoryCursor());
    render(await Page({ searchParams: Promise.resolve({ cursor: "bad" }) }));
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid history filters or cursor");
  });
  it("provides an accessible failed-query state without exposing infrastructure errors", async () => {
    mocks.list.mockRejectedValue(new Error("postgres://secret-host claimToken SECRET"));
    const { container } = render(await Page({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("alert")).toHaveTextContent("temporarily unavailable");
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/executions");
    expect(container.textContent).not.toMatch(/postgres|secret-host|claimToken|SECRET/);
  });
});
