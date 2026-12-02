-- AlterTable
ALTER TABLE "EmailLog" ADD COLUMN     "error" TEXT;

-- AlterTable
ALTER TABLE "WhatsappLog" ADD COLUMN     "error" TEXT,
ADD COLUMN     "httpStatus" INTEGER,
ADD COLUMN     "providerMessageId" TEXT,
ADD COLUMN     "purpose" TEXT,
ADD COLUMN     "template" TEXT;

-- CreateIndex
CREATE INDEX "EmailLog_createdAt_idx" ON "EmailLog"("createdAt");

-- CreateIndex
CREATE INDEX "WhatsappLog_createdAt_idx" ON "WhatsappLog"("createdAt");

