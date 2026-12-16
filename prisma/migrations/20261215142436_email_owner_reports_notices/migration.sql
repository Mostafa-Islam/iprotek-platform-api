-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RentNoticeStage" AS ENUM ('OVERDUE', 'REMINDER_1', 'REMINDER_2');

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "logoFile" TEXT;

-- CreateTable
CREATE TABLE "EmailMessage" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "buildingId" TEXT,
    "type" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "cc" TEXT[],
    "subject" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "status" "EmailStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "relatedType" TEXT,
    "relatedId" TEXT,
    "dedupeKey" TEXT,
    "resendOfId" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerReport" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "agreementId" TEXT NOT NULL,
    "buildingId" TEXT,
    "month" DATE NOT NULL,
    "invoiceId" TEXT,
    "storedName" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OwnerReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentNotice" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "installmentId" TEXT NOT NULL,
    "stage" "RentNoticeStage" NOT NULL,
    "balance" DECIMAL(12,2) NOT NULL,
    "toEmail" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RentNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailMessage_companyId_createdAt_idx" ON "EmailMessage"("companyId", "createdAt");

-- CreateIndex
CREATE INDEX "EmailMessage_status_nextAttemptAt_idx" ON "EmailMessage"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "EmailMessage_relatedType_relatedId_idx" ON "EmailMessage"("relatedType", "relatedId");

-- CreateIndex
CREATE INDEX "EmailMessage_buildingId_idx" ON "EmailMessage"("buildingId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailMessage_companyId_dedupeKey_key" ON "EmailMessage"("companyId", "dedupeKey");

-- CreateIndex
CREATE INDEX "OwnerReport_companyId_month_idx" ON "OwnerReport"("companyId", "month");

-- CreateIndex
CREATE INDEX "OwnerReport_buildingId_idx" ON "OwnerReport"("buildingId");

-- CreateIndex
CREATE UNIQUE INDEX "OwnerReport_agreementId_month_key" ON "OwnerReport"("agreementId", "month");

-- CreateIndex
CREATE INDEX "RentNotice_companyId_createdAt_idx" ON "RentNotice"("companyId", "createdAt");

-- CreateIndex
CREATE INDEX "RentNotice_contractId_idx" ON "RentNotice"("contractId");

-- CreateIndex
CREATE UNIQUE INDEX "RentNotice_installmentId_stage_key" ON "RentNotice"("installmentId", "stage");

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailMessage" ADD CONSTRAINT "EmailMessage_resendOfId_fkey" FOREIGN KEY ("resendOfId") REFERENCES "EmailMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerReport" ADD CONSTRAINT "OwnerReport_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerReport" ADD CONSTRAINT "OwnerReport_agreementId_fkey" FOREIGN KEY ("agreementId") REFERENCES "Contract"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerReport" ADD CONSTRAINT "OwnerReport_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentNotice" ADD CONSTRAINT "RentNotice_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentNotice" ADD CONSTRAINT "RentNotice_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentNotice" ADD CONSTRAINT "RentNotice_installmentId_fkey" FOREIGN KEY ("installmentId") REFERENCES "RentInstallment"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
