-- CreateEnum
CREATE TYPE "WorkflowTriggerSource" AS ENUM ('MANUAL', 'WEBHOOK', 'SCHEDULE');

-- AlterTable
ALTER TABLE "WorkflowExecution" ADD COLUMN     "triggerKey" TEXT,
ADD COLUMN     "triggerSource" "WorkflowTriggerSource" NOT NULL DEFAULT 'MANUAL',
ALTER COLUMN "triggeredById" DROP NOT NULL;

-- CreateTable
CREATE TABLE "WorkflowWebhook" (
    "workflowId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "tokenDigest" CHAR(64) NOT NULL,
    "tokenHint" VARCHAR(4) NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rotatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowWebhook_pkey" PRIMARY KEY ("workflowId")
);

-- CreateTable
CREATE TABLE "WorkflowSchedule" (
    "workflowId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "publishedVersionId" TEXT NOT NULL,
    "intervalSeconds" INTEGER NOT NULL,
    "nextRunAt" TIMESTAMPTZ(3) NOT NULL,
    "lastRunAt" TIMESTAMPTZ(3),
    "lastOutcome" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowSchedule_pkey" PRIMARY KEY ("workflowId")
);

-- CreateIndex
CREATE INDEX "WorkflowWebhook_organizationId_idx" ON "WorkflowWebhook"("organizationId");

-- CreateIndex
CREATE INDEX "WorkflowSchedule_nextRunAt_idx" ON "WorkflowSchedule"("nextRunAt");

-- CreateIndex
CREATE INDEX "WorkflowSchedule_organizationId_idx" ON "WorkflowSchedule"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowExecution_workflowId_triggerSource_triggerKey_key" ON "WorkflowExecution"("workflowId", "triggerSource", "triggerKey");

-- AddForeignKey
ALTER TABLE "WorkflowWebhook" ADD CONSTRAINT "WorkflowWebhook_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowWebhook" ADD CONSTRAINT "WorkflowWebhook_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowWebhook" ADD CONSTRAINT "WorkflowWebhook_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowSchedule" ADD CONSTRAINT "WorkflowSchedule_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowSchedule" ADD CONSTRAINT "WorkflowSchedule_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowSchedule" ADD CONSTRAINT "WorkflowSchedule_publishedVersionId_fkey" FOREIGN KEY ("publishedVersionId") REFERENCES "WorkflowPublished"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Manual runs name their actor; automated runs carry a dedupe key instead.
ALTER TABLE "WorkflowExecution" ADD CONSTRAINT "WorkflowExecution_trigger_identity_check" CHECK (
  ("triggerSource" = 'MANUAL' AND "triggeredById" IS NOT NULL AND "triggerKey" IS NULL)
  OR ("triggerSource" <> 'MANUAL' AND "triggeredById" IS NULL AND "triggerKey" IS NOT NULL)
);

ALTER TABLE "WorkflowWebhook" ADD CONSTRAINT "WorkflowWebhook_tokenDigest_check" CHECK ("tokenDigest" ~ '^[0-9a-f]{64}$');

ALTER TABLE "WorkflowSchedule" ADD CONSTRAINT "WorkflowSchedule_intervalSeconds_check" CHECK ("intervalSeconds" BETWEEN 60 AND 2592000);

