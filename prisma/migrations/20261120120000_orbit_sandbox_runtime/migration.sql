-- Orbit isolated sandbox runtime (Phase 5):
--   - AgentComputer: additive runtime driver, isolation mode, egress allowlist & cutout,
--     resource quota config, hard TTL deadline, atomic kill-switch stamp, and last telemetry.
--   - AgentComputerAudit: additive monotonic sequence + SHA-256 hash chain columns
--     (`seq`, `prevHash`, `entryHash`) and `(agentId, seq)` index for immutability verification.
--   - AgentSandboxSnapshot: point-in-time workspace checkpoints, userId-guarded & RLS-enabled.
--
-- Expand-only: every new column on existing tables is nullable or defaulted.
-- Plain CREATE INDEX (never CONCURRENTLY) so Prisma executes safely inside a transaction.

-- AlterTable
ALTER TABLE "AgentComputer" ADD COLUMN     "driver" TEXT NOT NULL DEFAULT 'docker',
ADD COLUMN     "egressCutOff" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "egressPolicy" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "isolationMode" TEXT NOT NULL DEFAULT 'persistent_workspace',
ADD COLUMN     "killedAt" TIMESTAMP(3),
ADD COLUMN     "lastTelemetry" JSONB,
ADD COLUMN     "quotaConfig" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "ttlExpiresAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "AgentComputerAudit" ADD COLUMN     "entryHash" TEXT,
ADD COLUMN     "prevHash" TEXT,
ADD COLUMN     "seq" INTEGER;

-- CreateTable
CREATE TABLE "AgentSandboxSnapshot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "driver" TEXT NOT NULL DEFAULT 'docker',
    "snapshotRef" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL DEFAULT 0,
    "fileCount" INTEGER NOT NULL DEFAULT 0,
    "sha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "AgentSandboxSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentComputerAudit_agentId_seq_idx" ON "AgentComputerAudit"("agentId", "seq");

-- CreateIndex
CREATE INDEX "AgentSandboxSnapshot_userId_agentId_createdAt_idx" ON "AgentSandboxSnapshot"("userId", "agentId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentSandboxSnapshot_expiresAt_idx" ON "AgentSandboxSnapshot"("expiresAt");

-- AddForeignKey
ALTER TABLE "AgentSandboxSnapshot" ADD CONSTRAINT "AgentSandboxSnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentSandboxSnapshot" ADD CONSTRAINT "AgentSandboxSnapshot_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Closed to PostgREST like every other user-owned table.
ALTER TABLE "AgentSandboxSnapshot" ENABLE ROW LEVEL SECURITY;
