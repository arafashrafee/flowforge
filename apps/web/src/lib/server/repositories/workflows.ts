import { db, type Workflow } from "@flowforge/db";

export type WorkflowInput = {
  name: string;
  description?: string | null;
};

/**
 * Organization-scoped workflow data access. Every function requires the
 * verified server-side organization id as its first argument and always
 * filters by it. There is intentionally no generic "find many" variant that
 * could be called without a tenant scope.
 */

export async function listWorkflowsForOrganization(
  organizationId: string,
): Promise<Workflow[]> {
  return db.workflow.findMany({
    where: { organizationId },
    orderBy: [{ updatedAt: "desc" }],
  });
}

export async function findWorkflowForOrganization(
  organizationId: string,
  workflowId: string,
): Promise<Workflow | null> {
  return db.workflow.findFirst({
    where: { id: workflowId, organizationId },
  });
}

export async function createWorkflowForOrganization(
  organizationId: string,
  input: WorkflowInput,
): Promise<Workflow> {
  return db.workflow.create({
    data: {
      organizationId,
      name: input.name,
      description: input.description ?? null,
    },
  });
}

export async function updateWorkflowForOrganization(
  organizationId: string,
  workflowId: string,
  input: Partial<WorkflowInput>,
): Promise<Workflow | null> {
  const count = await db.workflow.updateMany({
    where: { id: workflowId, organizationId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined
        ? { description: input.description ?? null }
        : {}),
    },
  });
  if (count.count === 0) return null;
  return db.workflow.findFirst({
    where: { id: workflowId, organizationId },
  });
}

export async function deleteWorkflowForOrganization(
  organizationId: string,
  workflowId: string,
): Promise<boolean> {
  const count = await db.workflow.deleteMany({
    where: { id: workflowId, organizationId },
  });
  return count.count > 0;
}
