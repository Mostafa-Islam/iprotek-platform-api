/*
  Warnings:

  - A unique constraint covering the columns `[defectId]` on the table `WorkRequest` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "DlpPeriodStatus" AS ENUM ('ACTIVE', 'CLOSED');

-- CreateEnum
CREATE TYPE "DefectSeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "DefectSource" AS ENUM ('STAFF', 'RESIDENT', 'INSPECTION');

-- CreateEnum
CREATE TYPE "DefectStatus" AS ENUM ('REPORTED', 'ELIGIBLE', 'NOT_ELIGIBLE', 'SENT', 'INSPECTED', 'RECTIFIED', 'REOPENED', 'CLOSED', 'CONVERTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DefectInspectionAction" AS ENUM ('RECTIFY', 'NOT_LIABLE');

-- CreateEnum
CREATE TYPE "DefectPhotoKind" AS ENUM ('REPORTED', 'INSPECTION', 'RECTIFIED');

-- CreateEnum
CREATE TYPE "DefectActivityType" AS ENUM ('CREATED', 'UPDATED', 'STATUS_CHANGED', 'INSPECTION', 'PHOTO', 'COMMENT');

-- AlterEnum
ALTER TYPE "CategoryType" ADD VALUE 'DEFECT';

-- AlterTable
ALTER TABLE "WorkRequest" ADD COLUMN     "defectId" TEXT;

-- CreateTable
CREATE TABLE "DlpPeriod" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "contractRef" TEXT,
    "handoverDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "retentionAmount" DECIMAL(12,2),
    "retentionNotes" TEXT,
    "notes" TEXT,
    "status" "DlpPeriodStatus" NOT NULL DEFAULT 'ACTIVE',
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "closedByName" TEXT,
    "closeNote" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DlpPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Defect" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "defectNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "categoryId" TEXT,
    "severity" "DefectSeverity" NOT NULL,
    "status" "DefectStatus" NOT NULL DEFAULT 'REPORTED',
    "buildingId" TEXT NOT NULL,
    "levelId" TEXT,
    "unitId" TEXT,
    "source" "DefectSource" NOT NULL,
    "reporterStaffId" TEXT,
    "reporterResidentId" TEXT,
    "reporterName" TEXT NOT NULL,
    "reportedOn" DATE NOT NULL,
    "reportedById" TEXT,
    "ruleEligible" BOOLEAN NOT NULL,
    "ruleReason" TEXT NOT NULL,
    "eligible" BOOLEAN,
    "eligibilityOverridden" BOOLEAN NOT NULL DEFAULT false,
    "eligibilityReason" TEXT,
    "assessedAt" TIMESTAMP(3),
    "assessedByName" TEXT,
    "dlpPeriodId" TEXT,
    "vendorId" TEXT,
    "sentAt" TIMESTAMP(3),
    "targetDate" DATE,
    "rectifiedAt" TIMESTAMP(3),
    "rectificationNote" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedByName" TEXT,
    "reopenCount" INTEGER NOT NULL DEFAULT 0,
    "backCharge" BOOLEAN NOT NULL DEFAULT false,
    "cancelReason" TEXT,
    "workOrderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Defect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DefectInspection" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "defectId" TEXT NOT NULL,
    "inspectedOn" DATE NOT NULL,
    "attendees" TEXT[],
    "contractorRep" TEXT,
    "findings" TEXT NOT NULL,
    "agreedAction" "DefectInspectionAction" NOT NULL,
    "targetDate" DATE,
    "recordedById" TEXT,
    "recordedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DefectInspection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DefectPhoto" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "defectId" TEXT NOT NULL,
    "inspectionId" TEXT,
    "kind" "DefectPhotoKind" NOT NULL,
    "fileName" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "uploadedById" TEXT,
    "uploadedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DefectPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DefectActivity" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "defectId" TEXT NOT NULL,
    "type" "DefectActivityType" NOT NULL,
    "message" TEXT NOT NULL,
    "userId" TEXT,
    "actorName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DefectActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_DlpPeriodLevels" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_DlpPeriodLevels_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_DlpPeriodUnits" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_DlpPeriodUnits_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "DlpPeriod_companyId_idx" ON "DlpPeriod"("companyId");

-- CreateIndex
CREATE INDEX "DlpPeriod_buildingId_idx" ON "DlpPeriod"("buildingId");

-- CreateIndex
CREATE INDEX "DlpPeriod_vendorId_idx" ON "DlpPeriod"("vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "DlpPeriod_companyId_code_key" ON "DlpPeriod"("companyId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "Defect_workOrderId_key" ON "Defect"("workOrderId");

-- CreateIndex
CREATE INDEX "Defect_companyId_status_idx" ON "Defect"("companyId", "status");

-- CreateIndex
CREATE INDEX "Defect_buildingId_idx" ON "Defect"("buildingId");

-- CreateIndex
CREATE INDEX "Defect_unitId_idx" ON "Defect"("unitId");

-- CreateIndex
CREATE INDEX "Defect_vendorId_idx" ON "Defect"("vendorId");

-- CreateIndex
CREATE INDEX "Defect_dlpPeriodId_idx" ON "Defect"("dlpPeriodId");

-- CreateIndex
CREATE UNIQUE INDEX "Defect_companyId_defectNumber_key" ON "Defect"("companyId", "defectNumber");

-- CreateIndex
CREATE INDEX "DefectInspection_defectId_idx" ON "DefectInspection"("defectId");

-- CreateIndex
CREATE INDEX "DefectPhoto_defectId_idx" ON "DefectPhoto"("defectId");

-- CreateIndex
CREATE INDEX "DefectActivity_defectId_createdAt_idx" ON "DefectActivity"("defectId", "createdAt");

-- CreateIndex
CREATE INDEX "_DlpPeriodLevels_B_index" ON "_DlpPeriodLevels"("B");

-- CreateIndex
CREATE INDEX "_DlpPeriodUnits_B_index" ON "_DlpPeriodUnits"("B");

-- CreateIndex
CREATE UNIQUE INDEX "WorkRequest_defectId_key" ON "WorkRequest"("defectId");

-- AddForeignKey
ALTER TABLE "WorkRequest" ADD CONSTRAINT "WorkRequest_defectId_fkey" FOREIGN KEY ("defectId") REFERENCES "Defect"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DlpPeriod" ADD CONSTRAINT "DlpPeriod_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DlpPeriod" ADD CONSTRAINT "DlpPeriod_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DlpPeriod" ADD CONSTRAINT "DlpPeriod_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_levelId_fkey" FOREIGN KEY ("levelId") REFERENCES "Level"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_dlpPeriodId_fkey" FOREIGN KEY ("dlpPeriodId") REFERENCES "DlpPeriod"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DefectInspection" ADD CONSTRAINT "DefectInspection_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DefectInspection" ADD CONSTRAINT "DefectInspection_defectId_fkey" FOREIGN KEY ("defectId") REFERENCES "Defect"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DefectPhoto" ADD CONSTRAINT "DefectPhoto_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DefectPhoto" ADD CONSTRAINT "DefectPhoto_defectId_fkey" FOREIGN KEY ("defectId") REFERENCES "Defect"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DefectPhoto" ADD CONSTRAINT "DefectPhoto_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "DefectInspection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DefectActivity" ADD CONSTRAINT "DefectActivity_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DefectActivity" ADD CONSTRAINT "DefectActivity_defectId_fkey" FOREIGN KEY ("defectId") REFERENCES "Defect"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_DlpPeriodLevels" ADD CONSTRAINT "_DlpPeriodLevels_A_fkey" FOREIGN KEY ("A") REFERENCES "DlpPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_DlpPeriodLevels" ADD CONSTRAINT "_DlpPeriodLevels_B_fkey" FOREIGN KEY ("B") REFERENCES "Level"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_DlpPeriodUnits" ADD CONSTRAINT "_DlpPeriodUnits_A_fkey" FOREIGN KEY ("A") REFERENCES "DlpPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_DlpPeriodUnits" ADD CONSTRAINT "_DlpPeriodUnits_B_fkey" FOREIGN KEY ("B") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
