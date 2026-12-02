-- AlterEnum
ALTER TYPE "LedgerReferenceType" ADD VALUE 'BANK_VERIFICATION';

-- AlterTable
ALTER TABLE "Beneficiary" ADD COLUMN     "nameScore" INTEGER,
ADD COLUMN     "verified" BOOLEAN,
ADD COLUMN     "verifiedAt" TIMESTAMP(3),
ADD COLUMN     "verifiedName" TEXT,
ADD COLUMN     "verifyRef" TEXT;

-- CreateTable
CREATE TABLE "IntegrationConfig" (
    "kind" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'OFF',
    "name" TEXT NOT NULL DEFAULT '',
    "apiKey" TEXT NOT NULL DEFAULT '',
    "apiSecret" TEXT NOT NULL DEFAULT '',
    "config" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationConfig_pkey" PRIMARY KEY ("kind")
);

