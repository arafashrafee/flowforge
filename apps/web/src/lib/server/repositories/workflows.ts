import { db, Prisma, type Workflow, type WorkflowDraft, type WorkflowPublished } from "@flowforge/db";
import { isEligibleManualExecutionGraph, isHttpExecutionEnabled } from "@flowforge/validation";
import { findForeignCredentialIds } from "@/lib/server/repositories/credentials";

export type WorkflowInput = {
  name: string;
  description?: string | null;
};

export type WorkflowWithDraft = Workflow & { draft: WorkflowDraft | null };

export type WorkflowDraftSaveResult =
  | { ok: true; workflow: WorkflowWithDraft; draft: WorkflowDraft }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; currentRevision: number };

/**
 * Organization-scoped workflow data access. Every function requires the
 * verified server-side organization id as its first argument and always
 * filters by it. There is intentionally no generic "find many" variant that
 * could be called without a tenant scope.
 */

export async function listWorkflowsForOrganization(
  organizationId: string,
): Promise<WorkflowWithDraft[]> {
  return db.workflow.findMany({
    where: { organizationId },
    orderBy: [{ updatedAt: "desc" }],
    include: { draft: true },
  });
}

/** The most recently updated workflows, for the overview page. */
export async function listRecentWorkflowsForOrganization(organizationId: string, limit = 5) {
  return db.workflow.findMany({
    where: { organizationId },
    orderBy: [{ updatedAt: "desc" }],
    take: limit,
    select: { id: true, name: true, updatedAt: true, activeVersionId: true },
  });
}

export async function findWorkflowForOrganization(
  organizationId: string,
  workflowId: string,
): Promise<WorkflowWithDraft | null> {
  return db.workflow.findFirst({
    where: { id: workflowId, organizationId },
    include: { draft: true },
  });
}

export async function findManualExecutionVersion(organizationId: string, workflowId: string) {
  const workflow = await db.workflow.findFirst({
    where: { id: workflowId, organizationId },
    select: { activeVersion: { select: { id: true, workflowId: true, version: true, content: true } } },
  });
  const version = workflow?.activeVersion;
  if (!version || version.workflowId !== workflowId || !isEligibleManualExecutionGraph(version.content, { allowHttp: isHttpExecutionEnabled(process.env) })) return null;
  // Begin the retry window before the first submission can reach admission.
  return { id: version.id, number: version.version, retryUntil: Date.now() + (24 * 60 - 1) * 60_000 };
}

export async function createWorkflowForOrganization(
  organizationId: string,
  input: WorkflowInput,
): Promise<WorkflowWithDraft> {
  const workflow = await db.workflow.create({
    data: {
      organizationId,
      name: input.name,
      description: input.description ?? null,
    },
    include: { draft: true },
  });
  return workflow;
}

export async function createWorkflowWithDraftForOrganization(
  organizationId: string,
  input: WorkflowInput,
  updatedBy: string,
  draftContent: unknown,
): Promise<WorkflowWithDraft> {
  return db.$transaction(async (tx) => {
    const workflow = await tx.workflow.create({
      data: {
        organizationId,
        name: input.name,
        description: input.description ?? null,
      },
    });

    const draft = await tx.workflowDraft.create({
      data: {
        workflowId: workflow.id,
        content: draftContent as never,
        revision: 1,
        updatedBy,
      },
    });

    return { ...workflow, draft };
  });
}

export async function updateWorkflowForOrganization(
  organizationId: string,
  workflowId: string,
  input: Partial<WorkflowInput>,
): Promise<WorkflowWithDraft | null> {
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
    include: { draft: true },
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

export type SaveWorkflowDraftInput = {
  name?: string;
  description?: string | null;
  draft?: unknown;
  revision?: number;
};

export async function saveWorkflowDraft(
  organizationId: string,
  workflowId: string,
  input: SaveWorkflowDraftInput,
  updatedBy: string,
): Promise<
  | { ok: true; workflow: WorkflowWithDraft; draft: WorkflowDraft | null }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; currentRevision: number }
> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workflowId})::bigint)`;

    const workflow = await tx.workflow.findFirst({
      where: { id: workflowId, organizationId },
    });
    if (!workflow) return { ok: false, reason: "not_found" };

    let existing: WorkflowDraft | null = null;
    try {
      existing = await tx.workflowDraft.findUnique({
        where: { workflowId },
      });
    } catch {
      existing = null;
    }

    if (
      input.revision !== undefined &&
      existing &&
      existing.revision !== input.revision
    ) {
      return { ok: false, reason: "conflict", currentRevision: existing.revision };
    }

    const nextWorkflow = await tx.workflow.update({
      where: { id: workflowId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined
          ? { description: input.description ?? null }
          : {}),
        updatedAt: new Date(),
      },
    });

    let draft = existing;
    if (input.draft !== undefined) {
      const nextRevision = (existing?.revision ?? 0) + 1;
      draft = await tx.workflowDraft.upsert({
        where: { workflowId },
        create: {
          workflowId,
          content: input.draft as never,
          revision: 1,
          updatedBy,
        },
        update: {
          content: input.draft as never,
          revision: nextRevision,
          updatedBy,
        },
      });
    }

    return {
      ok: true,
      workflow: { ...nextWorkflow, draft },
      draft: draft ?? null,
    };
  });
}

export type PublishWorkflowResult =
  | {
      ok: true;
      version: number;
      publishedVersionId: string;
      publishedAt: Date;
    }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; currentRevision?: number }
  | { ok: false; reason: "invalid" };

export async function listWorkflowVersions(
  organizationId: string,
  workflowId: string,
): Promise<{ activeVersionId: string | null; versions: unknown[] } | null> {
  const workflow = await db.workflow.findFirst({
    where: { id: workflowId, organizationId },
    select: { id: true, activeVersionId: true },
  });
  if (!workflow) return null;

  const versions = await db.workflowPublished.findMany({
    where: { workflowId },
    orderBy: { version: "desc" },
    select: {
      id: true,
      workflowId: true,
      version: true,
      publishedBy: true,
      publishedAt: true,
      user: { select: { id: true, name: true, email: true } },
    },
  });
  return {
    activeVersionId: workflow.activeVersionId,
    versions: versions.map((version) => ({
      ...version,
      active: version.id === workflow.activeVersionId,
    })),
  };
}

export async function findWorkflowVersion(
  organizationId: string,
  workflowId: string,
  version: number,
): Promise<unknown | null> {
  const workflow = await db.workflow.findFirst({
    where: { id: workflowId, organizationId },
    select: { id: true },
  });
  if (!workflow) return null;

  return db.workflowPublished.findUnique({
    where: {
      workflowId_version: { workflowId, version },
    },
  });
}

export async function publishWorkflowVersion(
  organizationId: string,
  workflowId: string,
  expectedRevision: number | undefined,
  publishingUserId: string,
): Promise<PublishWorkflowResult> {
  const maxSerializationRetries = 3;
  for (let attempt = 0; attempt < maxSerializationRetries; attempt += 1) {
    try {
      return await db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workflowId})::bigint)`;

          const workflow = await tx.workflow.findFirst({
            where: { id: workflowId, organizationId },
          });
          if (!workflow) return { ok: false, reason: "not_found" };

          const draft = await tx.workflowDraft.findUnique({
            where: { workflowId },
          });

          if (expectedRevision !== undefined && draft?.revision !== expectedRevision) {
            return {
              ok: false,
              reason: "conflict",
              currentRevision: draft?.revision ?? 0,
            };
          }

          if (!draft?.content) {
            return { ok: false, reason: "invalid" };
          }

          const { workflowDraftContentSchema } = await import("@/lib/workflows/draft-schema");
          const { validateWorkflowGraph } = await import("@/lib/workflows/validate-workflow-graph");
          let content: (typeof workflowDraftContentSchema)["_output"];
          try {
            content = workflowDraftContentSchema.parse(draft.content);
          } catch {
            return { ok: false, reason: "invalid" };
          }

          if (content.nodes.length === 0) return { ok: false, reason: "invalid" };

          const graph = validateWorkflowGraph(content.nodes as never, content.edges as never);
          const blockingIssues = graph.filter(
            (issue) => issue.severity === "error" || issue.severity === "warning",
          );
          if (blockingIssues.length > 0) return { ok: false, reason: "invalid" };

          // Credential references are ids only and must belong to this tenant.
          // The worker re-checks tenant binding at run time (fail closed).
          const credentialIds = content.nodes.flatMap((node) => {
            const config = node.data.config as { kind?: string; credentialId?: unknown };
            return config.kind === "httpRequest" && typeof config.credentialId === "string" ? [config.credentialId] : [];
          });
          if ((await findForeignCredentialIds(organizationId, credentialIds, tx)).length > 0) {
            return { ok: false, reason: "invalid" };
          }

          const latest = await tx.workflowPublished.findFirst({
            where: { workflowId },
            orderBy: { version: "desc" },
            select: { version: true },
          });
          const nextVersion = (latest?.version ?? 0) + 1;

          let published: WorkflowPublished;
          try {
            published = await tx.workflowPublished.create({
              data: {
                workflowId,
                version: nextVersion,
                content: content as never,
                publishedBy: publishingUserId,
              },
            });
          } catch (error) {
            if (
              error instanceof Prisma.PrismaClientKnownRequestError &&
              error.code === "P2002"
            ) {
              return { ok: false, reason: "conflict", currentRevision: draft.revision };
            }
            throw error;
          }

          await tx.workflow.update({
            where: { id: workflowId },
            data: {
              activeVersionId: published.id,
              updatedAt: new Date(),
            },
          });
          const { syncWorkflowSchedule } = await import("@/lib/server/triggers/schedule-sync");
          await syncWorkflowSchedule(tx, {
            organizationId, workflowId, publishedVersionId: published.id, content,
          });

          return {
            ok: true,
            version: published.version,
            publishedVersionId: published.id,
            publishedAt: published.publishedAt,
          };
        },
        { isolationLevel: "Serializable" },
      );
    } catch (error) {
      const retryable =
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retryable || attempt === maxSerializationRetries - 1) throw error;
    }
  }

  throw new Error("Serializable workflow publish retry loop exhausted.");
}

export type RestoreWorkflowVersionResult =
  | { ok: true; draft: WorkflowDraft }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; currentRevision: number }
  | { ok: false; reason: "invalid" };

export async function restoreWorkflowVersion(
  organizationId: string,
  workflowId: string,
  version: number,
  expectedRevision: number,
  updatedBy: string,
): Promise<RestoreWorkflowVersionResult> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workflowId})::bigint)`;

    const workflow = await tx.workflow.findFirst({
      where: { id: workflowId, organizationId },
      select: { id: true },
    });
    if (!workflow) return { ok: false, reason: "not_found" };

    const snapshot = await tx.workflowPublished.findUnique({
      where: { workflowId_version: { workflowId, version } },
    });
    if (!snapshot) return { ok: false, reason: "not_found" };
    const existing = await tx.workflowDraft.findUnique({ where: { workflowId } });
    if ((existing?.revision ?? 0) !== expectedRevision) {
      return { ok: false, reason: "conflict", currentRevision: existing?.revision ?? 0 };
    }

    const { workflowDraftContentSchema } = await import("@/lib/workflows/draft-schema");
    const parsed = workflowDraftContentSchema.safeParse(snapshot.content);
    if (!parsed.success) return { ok: false, reason: "invalid" };

    const draft = await tx.workflowDraft.upsert({
      where: { workflowId },
      create: {
        workflowId,
        content: parsed.data as never,
        revision: 1,
        updatedBy,
      },
      update: {
        content: parsed.data as never,
        revision: expectedRevision + 1,
        updatedBy,
      },
    });
    return { ok: true, draft };
  }, { isolationLevel: "Serializable" });
}

export type ActivateWorkflowVersionResult =
  | { ok: true; activeVersionId: string }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; activeVersionId: string | null };

export async function activateWorkflowVersion(
  organizationId: string,
  workflowId: string,
  version: number,
  expectedActiveVersionId: string | null,
): Promise<ActivateWorkflowVersionResult> {
  const maxSerializationRetries = 3;
  for (let attempt = 0; attempt < maxSerializationRetries; attempt += 1) {
    try {
      return await db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workflowId})::bigint)`;

        const workflow = await tx.workflow.findFirst({
          where: { id: workflowId, organizationId },
          select: { id: true, activeVersionId: true },
        });
        if (!workflow) return { ok: false, reason: "not_found" };
        if (workflow.activeVersionId !== expectedActiveVersionId) {
          return { ok: false, reason: "conflict", activeVersionId: workflow.activeVersionId };
        }

        const target = await tx.workflowPublished.findUnique({
          where: { workflowId_version: { workflowId, version } },
          select: { id: true, content: true },
        });
        if (!target) return { ok: false, reason: "not_found" };

        await tx.workflow.update({
          where: { id: workflowId },
          data: { activeVersionId: target.id, updatedAt: new Date() },
        });
        const { syncWorkflowSchedule } = await import("@/lib/server/triggers/schedule-sync");
        await syncWorkflowSchedule(tx, {
          organizationId, workflowId, publishedVersionId: target.id, content: target.content,
        });
        return { ok: true, activeVersionId: target.id };
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      const retryable =
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retryable || attempt === maxSerializationRetries - 1) throw error;
    }
  }
  throw new Error("Serializable workflow activation retry loop exhausted.");
}
