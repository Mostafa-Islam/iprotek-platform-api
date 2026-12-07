/*
  Warnings:

  - A unique constraint covering the columns `[ppmKey]` on the table `WorkOrder` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "PpmFrequencyUnit" AS ENUM ('DAY', 'WEEK', 'MONTH', 'YEAR');

-- CreateEnum
CREATE TYPE "PpmPlanStatus" AS ENUM ('ACTIVE', 'PAUSED');

-- CreateEnum
CREATE TYPE "PpmAssignmentMode" AS ENUM ('STAFF', 'SKILL');

-- CreateEnum
CREATE TYPE "PpmWorkOrderMode" AS ENUM ('PER_ASSET', 'SINGLE');

-- AlterTable
ALTER TABLE "WorkOrder" ADD COLUMN     "estimatedMinutes" INTEGER,
ADD COLUMN     "ppmKey" TEXT,
ADD COLUMN     "ppmPlanId" TEXT,
ADD COLUMN     "ppmPreviousOpen" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "WorkOrderTask" (
    "id" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "doneAt" TIMESTAMP(3),
    "doneById" TEXT,
    "doneByName" TEXT,

    CONSTRAINT "WorkOrderTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PpmPlan" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "planNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "categoryId" TEXT NOT NULL,
    "workOrderCategoryId" TEXT,
    "priority" "WorkOrderPriority",
    "buildingId" TEXT NOT NULL,
    "levelId" TEXT,
    "unitId" TEXT,
    "assignmentMode" "PpmAssignmentMode" NOT NULL DEFAULT 'STAFF',
    "skill" TEXT,
    "estimatedMinutes" INTEGER,
    "workOrderMode" "PpmWorkOrderMode" NOT NULL DEFAULT 'PER_ASSET',
    "frequencyUnit" "PpmFrequencyUnit" NOT NULL,
    "interval" INTEGER NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "leadDays" INTEGER NOT NULL DEFAULT 0,
    "nextDueDate" DATE NOT NULL,
    "status" "PpmPlanStatus" NOT NULL DEFAULT 'ACTIVE',
    "pausedAt" TIMESTAMP(3),
    "pausedById" TEXT,
    "lastRunAt" TIMESTAMP(3),
    "lastRunNote" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PpmPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PpmTask" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "title" TEXT NOT NULL,

    CONSTRAINT "PpmTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_PpmPlanAssets" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_PpmPlanAssets_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_WorkOrderPpmAssets" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_WorkOrderPpmAssets_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_PpmPlanAssignees" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_PpmPlanAssignees_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "WorkOrderTask_workOrderId_idx" ON "WorkOrderTask"("workOrderId");

-- CreateIndex
CREATE INDEX "PpmPlan_companyId_idx" ON "PpmPlan"("companyId");

-- CreateIndex
CREATE INDEX "PpmPlan_status_nextDueDate_idx" ON "PpmPlan"("status", "nextDueDate");

-- CreateIndex
CREATE INDEX "PpmPlan_buildingId_idx" ON "PpmPlan"("buildingId");

-- CreateIndex
CREATE UNIQUE INDEX "PpmPlan_companyId_planNumber_key" ON "PpmPlan"("companyId", "planNumber");

-- CreateIndex
CREATE INDEX "PpmTask_planId_idx" ON "PpmTask"("planId");

-- CreateIndex
CREATE INDEX "_PpmPlanAssets_B_index" ON "_PpmPlanAssets"("B");

-- CreateIndex
CREATE INDEX "_WorkOrderPpmAssets_B_index" ON "_WorkOrderPpmAssets"("B");

-- CreateIndex
CREATE INDEX "_PpmPlanAssignees_B_index" ON "_PpmPlanAssignees"("B");

-- CreateIndex
CREATE UNIQUE INDEX "WorkOrder_ppmKey_key" ON "WorkOrder"("ppmKey");

-- CreateIndex
CREATE INDEX "WorkOrder_ppmPlanId_idx" ON "WorkOrder"("ppmPlanId");

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_ppmPlanId_fkey" FOREIGN KEY ("ppmPlanId") REFERENCES "PpmPlan"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrderTask" ADD CONSTRAINT "WorkOrderTask_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrderTask" ADD CONSTRAINT "WorkOrderTask_doneById_fkey" FOREIGN KEY ("doneById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PpmPlan" ADD CONSTRAINT "PpmPlan_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PpmPlan" ADD CONSTRAINT "PpmPlan_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PpmPlan" ADD CONSTRAINT "PpmPlan_workOrderCategoryId_fkey" FOREIGN KEY ("workOrderCategoryId") REFERENCES "Category"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PpmPlan" ADD CONSTRAINT "PpmPlan_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PpmPlan" ADD CONSTRAINT "PpmPlan_levelId_fkey" FOREIGN KEY ("levelId") REFERENCES "Level"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PpmPlan" ADD CONSTRAINT "PpmPlan_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PpmPlan" ADD CONSTRAINT "PpmPlan_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PpmPlan" ADD CONSTRAINT "PpmPlan_pausedById_fkey" FOREIGN KEY ("pausedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PpmTask" ADD CONSTRAINT "PpmTask_planId_fkey" FOREIGN KEY ("planId") REFERENCES "PpmPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_PpmPlanAssets" ADD CONSTRAINT "_PpmPlanAssets_A_fkey" FOREIGN KEY ("A") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_PpmPlanAssets" ADD CONSTRAINT "_PpmPlanAssets_B_fkey" FOREIGN KEY ("B") REFERENCES "PpmPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_WorkOrderPpmAssets" ADD CONSTRAINT "_WorkOrderPpmAssets_A_fkey" FOREIGN KEY ("A") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_WorkOrderPpmAssets" ADD CONSTRAINT "_WorkOrderPpmAssets_B_fkey" FOREIGN KEY ("B") REFERENCES "WorkOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_PpmPlanAssignees" ADD CONSTRAINT "_PpmPlanAssignees_A_fkey" FOREIGN KEY ("A") REFERENCES "PpmPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_PpmPlanAssignees" ADD CONSTRAINT "_PpmPlanAssignees_B_fkey" FOREIGN KEY ("B") REFERENCES "Staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;
