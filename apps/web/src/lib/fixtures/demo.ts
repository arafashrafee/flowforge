/**
 * ============================================================================
 *  DEMO FIXTURES — synthetic preview data. NOT production metrics.
 * ============================================================================
 *  Phase 0.4A has no workflow API yet. Everything in this file is
 *  hard-coded demo data that the dashboard renders with an explicit
 *  "Demo data" badge. Phase 0.4B+ replaces these consumers with real
 *  queries; this module should then be DELETED, not repurposed as a cache.
 */

export const DEMO_LABEL = "Demo data";

/**
 * Fixed anchor "today" for the demo series. All fixture timestamps and the
 * 30-day activity buckets are relative to this date, so label rendering is
 * deterministic (and static-prerender-safe in Next.js 16) — never the wall
 * clock.
 */
export const DEMO_TODAY_ISO = "2026-11-05T12:04:00Z";
export const DEMO_TODAY = new Date(DEMO_TODAY_ISO);

/** Header metrics rendered on the Overview page. */
export interface DemoMetric {
  id: string;
  label: string;
  value: string;
  /** Short, honest context line — e.g. "across demo fixtures". */
  context: string;
}

export const DEMO_METRICS: DemoMetric[] = [
  {
    id: "workflows",
    label: "Workflows",
    value: "3",
    context: "demo fixtures",
  },
  {
    id: "executions",
    label: "Executions (24h)",
    value: "—",
    context: "no collector connected",
  },
  {
    id: "success-rate",
    label: "Success rate",
    value: "—",
    context: "no collector connected",
  },
  {
    id: "avg-duration",
    label: "Avg. duration",
    value: "—",
    context: "no collector connected",
  },
];

export type DemoWorkflowStatus = "published" | "draft" | "paused";
export type DemoTrigger = "Webhook" | "Manual" | "Schedule";

export interface DemoWorkflow {
  id: string;
  name: string;
  description: string;
  status: DemoWorkflowStatus;
  trigger: DemoTrigger;
  steps: number;
  updatedAt: string;
  /** ISO timestamp backing `updatedAt` — gives sorting a stable key. */
  updatedAtIso: string;
}

export const DEMO_WORKFLOWS: DemoWorkflow[] = [
  {
    id: "wf_demo_1",
    name: "Order → CRM sync",
    description: "Push qualifying orders from webhooks into a CRM endpoint.",
    status: "draft",
    trigger: "Webhook",
    steps: 4,
    updatedAt: "2 min ago",
    updatedAtIso: "2026-11-05T06:46:00Z",
  },
  {
    id: "wf_demo_2",
    name: "Daily digest email",
    description: "Scheduled summary that would email the team every morning.",
    status: "published",
    trigger: "Schedule",
    steps: 3,
    updatedAt: "1 hr ago",
    updatedAtIso: "2026-11-05T06:00:00Z",
  },
  {
    id: "wf_demo_3",
    name: "Failure notifier",
    description: "Illustrative alerting workflow for failed executions.",
    status: "paused",
    trigger: "Manual",
    steps: 2,
    updatedAt: "Yesterday",
    updatedAtIso: "2026-11-04T18:30:00Z",
  },
];

export type DemoExecutionStatus = "success" | "failed" | "running";

export interface DemoExecution {
  id: string;
  workflowName: string;
  wfRef: string;
  status: DemoExecutionStatus;
  trigger: DemoTrigger;
  /** Display string for duration ("1.2s"). */
  duration: string;
  /** Milliseconds backing duration sorting. */
  durationMs: number;
  /** Display timestamp ("12:04"). */
  at: string;
  /** ISO timestamp backing `at` for stable sorting. */
  atIso: string;
  /** Synthetic log lines shown inside the expandable detail row. */
  logs: string[];
}

export const DEMO_EXECUTIONS: DemoExecution[] = [
  {
    id: "ex_demo_1",
    wfRef: "wf_demo_1",
    workflowName: "Order → CRM sync",
    status: "success",
    trigger: "Manual",
    duration: "1.2s",
    durationMs: 1200,
    at: "12:04",
    atIso: "2026-11-05T12:04:00Z",
    logs: [
      "12:04:00.000  trigger    manual run accepted (req_id=req_demo_1)",
      "12:04:00.104  node:webhook   resolved payload · 2 keys",
      "12:04:00.120  node:condition evaluated `amount > 100` → true",
      "12:04:00.910  node:http      POST crm.example/orders → 201 (demo)",
      "12:04:01.402  node:email     queued notification (outbox write)",
      "12:04:01.200  engine     success — 4/5 nodes in 1.20s",
    ],
  },
  {
    id: "ex_demo_2",
    wfRef: "wf_demo_2",
    workflowName: "Daily digest email",
    status: "failed",
    trigger: "Manual",
    duration: "0.4s",
    durationMs: 400,
    at: "11:47",
    atIso: "2026-11-05T11:47:00Z",
    logs: [
      "11:47:00.000  trigger    manual run accepted (req_id=req_demo_2)",
      "11:47:00.098  node:schedule   fired (demo)",
      "11:47:00.221  node:email  provider returned 401 (fixture: credentials missing)",
      "11:47:00.400  engine     failed at node:email — would retry with backoff in Phase 3",
    ],
  },
  {
    id: "ex_demo_3",
    wfRef: "wf_demo_3",
    workflowName: "Failure notifier",
    status: "success",
    trigger: "Manual",
    duration: "0.9s",
    durationMs: 900,
    at: "11:32",
    atIso: "2026-11-05T11:32:00Z",
    logs: [
      "11:32:00.000  trigger    manual run accepted (req_id=req_demo_3)",
      "11:32:00.092  node:webhook   resolved payload · 1 keys",
      "11:32:00.540  node:condition evaluated `severity == high` → false",
      "11:32:00.899  engine     success — early exit branch (2/2 nodes)",
    ],
  },
  {
    id: "ex_demo_4",
    wfRef: "wf_demo_1",
    workflowName: "Order → CRM sync",
    status: "running",
    trigger: "Manual",
    duration: "—",
    durationMs: -1,
    at: "11:19",
    atIso: "2026-11-05T11:19:00Z",
    logs: [
      "11:19:00.000  trigger    manual run accepted (req_id=req_demo_4)",
      "11:19:00.138  node:webhook   resolved payload · 2 keys",
      "11:19:00.151  node:condition evaluated `amount > 100` → true",
      "11:19:00.470  node:http      POST crm.example/orders → 429 (fixture: rate limit)",
      "11:19:00.480  engine     still running — wait for live status in 0.4B+",
    ],
  },
  {
    id: "ex_demo_5",
    wfRef: "wf_demo_2",
    workflowName: "Daily digest email",
    status: "success",
    trigger: "Manual",
    duration: "0.8s",
    durationMs: 800,
    at: "10:58",
    atIso: "2026-11-05T10:58:00Z",
    logs: [
      "10:58:00.000  trigger    manual run accepted (req_id=req_demo_5)",
      "10:58:00.090  node:schedule   fired (demo)",
      "10:58:00.655  node:email  200 OK — queued 1 message (demo outbox)",
      "10:58:00.800  engine     success — 2/3 nodes in 0.80s",
    ],
  },
];

/**
 * Deterministic 30-day daily buckets powering the analytics chart.
 * `daysAgo: 0` is "today". Shape is deliberately story-like:
 * a steady weekday base, weekend dips, and a failure spike 9 days ago.
 * Counts are fixtures — never presented as real production data.
 */
export interface DemoActivityBucket {
  /** 0 = demo-today (DEMO_TODAY), 1 = the day before, … 29. */
  daysAgo: number;
  success: number;
  failed: number;
}

export const DEMO_ACTIVITY_BUCKETS: DemoActivityBucket[] = [
  { daysAgo: 0, success: 12, failed: 2 },
  { daysAgo: 1, success: 14, failed: 1 },
  { daysAgo: 2, success: 10, failed: 3 },
  { daysAgo: 3, success: 15, failed: 1 },
  { daysAgo: 4, success: 18, failed: 0 },
  { daysAgo: 5, success: 9, failed: 2 },
  { daysAgo: 6, success: 7, failed: 1 },
  { daysAgo: 7, success: 13, failed: 2 },
  { daysAgo: 8, success: 16, failed: 3 },
  { daysAgo: 9, success: 8, failed: 9 },
  { daysAgo: 10, success: 12, failed: 1 },
  { daysAgo: 11, success: 14, failed: 2 },
  { daysAgo: 12, success: 17, failed: 1 },
  { daysAgo: 13, success: 11, failed: 2 },
  { daysAgo: 14, success: 6, failed: 1 },
  { daysAgo: 15, success: 8, failed: 0 },
  { daysAgo: 16, success: 12, failed: 1 },
  { daysAgo: 17, success: 15, failed: 2 },
  { daysAgo: 18, success: 13, failed: 1 },
  { daysAgo: 19, success: 9, failed: 2 },
  { daysAgo: 20, success: 11, failed: 0 },
  { daysAgo: 21, success: 14, failed: 1 },
  { daysAgo: 22, success: 18, failed: 3 },
  { daysAgo: 23, success: 10, failed: 1 },
  { daysAgo: 24, success: 7, failed: 2 },
  { daysAgo: 25, success: 12, failed: 1 },
  { daysAgo: 26, success: 16, failed: 2 },
  { daysAgo: 27, success: 20, failed: 3 },
  { daysAgo: 28, success: 9, failed: 1 },
  { daysAgo: 29, success: 13, failed: 2 },
];

export type DemoIntegrationStatus = "connected" | "available";

export interface DemoIntegration {
  id: string;
  name: string;
  category: string;
  description: string;
  status: DemoIntegrationStatus;
}

export const DEMO_INTEGRATIONS: DemoIntegration[] = [
  {
    id: "int_webhook",
    name: "Webhook triggers",
    category: "Triggers",
    description: "Signed URLs that start workflows from external events.",
    status: "connected",
  },
  {
    id: "int_http",
    name: "HTTP request",
    category: "Actions",
    description: "Call any API endpoint as a workflow step.",
    status: "available",
  },
  {
    id: "int_email",
    name: "Email (Resend)",
    category: "Actions",
    description: "Transactional email with templates and attachments.",
    status: "available",
  },
  {
    id: "int_schedule",
    name: "Schedule",
    category: "Triggers",
    description: "Cron-based triggers with timezone-aware rules.",
    status: "available",
  },
];

/** Static workspace identity shown in the shell (no tenancy yet). */
export const DEMO_WORKSPACE = {
  name: "Alara Workspace",
  plan: "Free preview",
  userName: "A. Alarafashrafee",
  initials: "AA",
};
