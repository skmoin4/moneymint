-- AlterTable
ALTER TABLE "SmsLog" ADD COLUMN     "dltTemplateId" TEXT,
ADD COLUMN     "error" TEXT,
ADD COLUMN     "httpStatus" INTEGER,
ADD COLUMN     "providerMessageId" TEXT;

-- CreateTable
CREATE TABLE "SmsGateway" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT 'SMS gateway',
    "mode" TEXT NOT NULL DEFAULT 'MOCK',
    "apiKey" TEXT NOT NULL DEFAULT '',
    "senderId" TEXT NOT NULL DEFAULT '',
    "entityId" TEXT NOT NULL DEFAULT '',
    "httpConfig" JSONB,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SmsGateway_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SmsTemplate" (
    "purpose" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "dltTemplateId" TEXT,
    "vendorTemplateId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SmsTemplate_pkey" PRIMARY KEY ("purpose")
);

-- CreateTable
CREATE TABLE "PushLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "devices" INTEGER NOT NULL DEFAULT 0,
    "delivered" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PushLog_createdAt_idx" ON "PushLog"("createdAt");

-- CreateIndex
CREATE INDEX "PushLog_userId_idx" ON "PushLog"("userId");

