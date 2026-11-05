import type { DemoExecutionStatus, DemoWorkflowStatus } from "@/lib/fixtures/demo";
import { Badge } from "@/components/ui/badge";

/** Map domain statuses to restrained badge variants. */
export const EXECUTION_STATUS_VARIANT: Record<
  DemoExecutionStatus,
  { variant: "success" | "danger" | "warning" | "neutral"; label: string }
> = {
  success: { variant: "success", label: "Success" },
  failed: { variant: "danger", label: "Failed" },
  running: { variant: "warning", label: "Running" },
};

export const WORKFLOW_STATUS_VARIANT: Record<
  DemoWorkflowStatus,
  { variant: "success" | "neutral" | "warning"; label: string }
> = {
  published: { variant: "success", label: "Published" },
  draft: { variant: "neutral", label: "Draft" },
  paused: { variant: "warning", label: "Paused" },
};

export function ExecutionStatusBadge({ status }: { status: DemoExecutionStatus }) {
  const { variant, label } = EXECUTION_STATUS_VARIANT[status];
  return <Badge variant={variant}>{label}</Badge>;
}

export function WorkflowStatusBadge({ status }: { status: DemoWorkflowStatus }) {
  const { variant, label } = WORKFLOW_STATUS_VARIANT[status];
  return <Badge variant={variant}>{label}</Badge>;
}
