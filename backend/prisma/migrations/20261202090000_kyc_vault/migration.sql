-- AlterTable
ALTER TABLE "KycRequest" ADD COLUMN     "aadhaarEncrypted" TEXT,
ADD COLUMN     "aadhaarHash" TEXT,
ADD COLUMN     "aadhaarLast4" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "aadhaarName" TEXT,
ADD COLUMN     "aadhaarNameScore" INTEGER,
ADD COLUMN     "aadhaarVerified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "address" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "autoApproved" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "dateOfBirth" DATE,
ADD COLUMN     "ekycData" JSONB,
ADD COLUMN     "fullName" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "panName" TEXT,
ADD COLUMN     "panNameScore" INTEGER,
ADD COLUMN     "panVerified" BOOLEAN,
ADD COLUMN     "pincode" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "shopName" TEXT,
ADD COLUMN     "verificationNote" TEXT,
ALTER COLUMN "aadhaarNumber" DROP NOT NULL;

-- CreateTable
CREATE TABLE "KycDocument" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kycRequestId" TEXT,
    "type" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KycDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EkycSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vendorRefId" TEXT NOT NULL,
    "aadhaarLast4" TEXT NOT NULL,
    "aadhaarHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OTP_SENT',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "result" JSONB,
    "error" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EkycSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EkycConfig" (
    "id" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'OFF',
    "name" TEXT NOT NULL DEFAULT 'eKYC vendor',
    "apiKey" TEXT NOT NULL DEFAULT '',
    "apiSecret" TEXT NOT NULL DEFAULT '',
    "autoApprove" BOOLEAN NOT NULL DEFAULT false,
    "httpConfig" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EkycConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "KycDocument_storageKey_key" ON "KycDocument"("storageKey");

-- CreateIndex
CREATE INDEX "KycDocument_userId_idx" ON "KycDocument"("userId");

-- CreateIndex
CREATE INDEX "KycDocument_kycRequestId_idx" ON "KycDocument"("kycRequestId");

-- CreateIndex
CREATE INDEX "EkycSession_userId_idx" ON "EkycSession"("userId");

-- CreateIndex
CREATE INDEX "KycRequest_aadhaarHash_idx" ON "KycRequest"("aadhaarHash");

-- CreateIndex
CREATE INDEX "KycRequest_panNumber_idx" ON "KycRequest"("panNumber");

-- AddForeignKey
ALTER TABLE "KycDocument" ADD CONSTRAINT "KycDocument_kycRequestId_fkey" FOREIGN KEY ("kycRequestId") REFERENCES "KycRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- AEPS transactions used to store the customer's full Aadhaar as the identifier: keep only the last 4.
UPDATE "LedgerEntry" l SET "description" = regexp_replace(l."description", t."identifier", 'XXXXXXXX' || right(t."identifier", 4), 'g')
  FROM "Transaction" t
  WHERE t."id" = l."referenceId" AND t."type" = 'AEPS' AND t."identifier" ~ '^[0-9]{12}$' AND l."description" IS NOT NULL;
UPDATE "Transaction" SET "identifier" = 'XXXXXXXX' || right("identifier", 4) WHERE "type" = 'AEPS' AND "identifier" ~ '^[0-9]{12}$';
