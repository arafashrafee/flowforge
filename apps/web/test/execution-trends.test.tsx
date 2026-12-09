import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ExecutionTrend } from "@/components/analytics/execution-trends";

const data = {
  startDay: "2026-12-08",
  endDay: "2026-12-10",
  daily: [{ day: "2026-12-08", count: 0 }, { day: "2026-12-09", count: 3 }],
  statuses: { QUEUED: 0, RUNNING: 0, COMPLETED: 3, FAILED: 0 },
  total: 3,
  successRate: 1,
};

describe("ExecutionTrend server markup", () => {
  // A <title> with several child nodes renders empty on the server in
  // React 19 but filled on the client, which broke hydration (#418) on
  // /analytics. Each bar's tooltip must be in the server HTML.
  it("renders each bar's SVG title text on the server", () => {
    const html = renderToStaticMarkup(<ExecutionTrend data={data} />);
    expect(html).toContain("<title>2026-12-08 UTC: 0 created</title>");
    expect(html).toContain("<title>2026-12-09 UTC: 3 created</title>");
    expect(html).not.toContain("<title></title>");
  });
});
