-- CreateEnum
CREATE TYPE "RatingSource" AS ENUM ('WORK_ORDER', 'SERVICE_REQUEST');

-- CreateEnum
CREATE TYPE "ServiceCategory" AS ENUM ('CLEANING', 'CAR_WASH', 'OTHER');

-- CreateEnum
CREATE TYPE "ServiceRequestStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'SCHEDULED', 'IN_PROGRESS', 'DONE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ServiceActorType" AS ENUM ('RESIDENT', 'OFFICE', 'SYSTEM');

-- CreateEnum
CREATE TYPE "ServiceRequestEventType" AS ENUM ('CREATED', 'APPROVED', 'REJECTED', 'ASSIGNED', 'STARTED', 'DONE', 'CANCELLED', 'CHARGED');

-- CreateEnum
CREATE TYPE "InspectionKind" AS ENUM ('MOVE_IN', 'MOVE_OUT');

-- CreateEnum
CREATE TYPE "InspectionStatus" AS ENUM ('OPEN', 'SIGNED', 'UNSIGNED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InspectionCondition" AS ENUM ('GOOD', 'FAIR', 'DAMAGED');

-- CreateEnum
CREATE TYPE "InspectionMeterType" AS ENUM ('ELECTRICITY', 'WATER');

-- CreateEnum
CREATE TYPE "InspectionParty" AS ENUM ('STAFF', 'RESIDENT');

-- AlterTable
ALTER TABLE "DepositDeduction" ADD COLUMN     "claimId" TEXT;

-- CreateTable
CREATE TABLE "Rating" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "sourceType" "RatingSource" NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "sourceTitle" TEXT NOT NULL,
    "sourceDoneAt" TIMESTAMP(3) NOT NULL,
    "buildingId" TEXT NOT NULL,
    "unitId" TEXT,
    "residentId" TEXT,
    "residentName" TEXT NOT NULL,
    "ratedByUserId" TEXT,
    "stars" INTEGER NOT NULL,
    "comment" TEXT,
    "vendorId" TEXT,
    "vendorName" TEXT,
    "categoryId" TEXT,
    "categoryName" TEXT,
    "serviceId" TEXT,
    "serviceName" TEXT,
    "handledAt" TIMESTAMP(3),
    "handledById" TEXT,
    "handledByName" TEXT,
    "handleNote" TEXT,
    "followUpId" TEXT,
    "followUpCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Rating_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RatingStaff" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "ratingId" TEXT NOT NULL,
    "staffId" TEXT,
    "staffName" TEXT NOT NULL,

    CONSTRAINT "RatingStaff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Service" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "category" "ServiceCategory" NOT NULL,
    "description" TEXT,
    "imageStored" TEXT,
    "imageName" TEXT,
    "imageMime" TEXT,
    "price" DECIMAL(12,2),
    "durationMinutes" INTEGER NOT NULL,
    "openingHours" JSONB NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 1,
    "minNoticeHours" INTEGER NOT NULL DEFAULT 0,
    "maxAdvanceDays" INTEGER NOT NULL DEFAULT 30,
    "cancelCutoffHours" INTEGER NOT NULL DEFAULT 24,
    "allowedTypes" "ResidentType"[],
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Service_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceRequest" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "serviceName" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "residentId" TEXT,
    "residentName" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "day" DATE NOT NULL,
    "status" "ServiceRequestStatus" NOT NULL,
    "notes" TEXT,
    "officeNotes" TEXT,
    "carPlate" TEXT,
    "parkingSpot" TEXT,
    "staffId" TEXT,
    "vendorId" TEXT,
    "assigneeName" TEXT,
    "price" DECIMAL(12,2),
    "charged" BOOLEAN NOT NULL DEFAULT false,
    "chargedAt" TIMESTAMP(3),
    "chargedByName" TEXT,
    "source" "ServiceActorType" NOT NULL,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "reason" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "doneNotes" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceRequestPhoto" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "uploadedById" TEXT,
    "uploadedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceRequestPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceRequestEvent" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "type" "ServiceRequestEventType" NOT NULL,
    "note" TEXT,
    "actorType" "ServiceActorType" NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceRequestEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Inspection" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "InspectionKind" NOT NULL,
    "status" "InspectionStatus" NOT NULL DEFAULT 'OPEN',
    "stayId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "residentId" TEXT,
    "residentName" TEXT NOT NULL,
    "inspectedOn" DATE,
    "notes" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "closedByName" TEXT,
    "closeReason" TEXT,
    "pdfStored" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Inspection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionItem" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "room" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "condition" "InspectionCondition",
    "note" TEXT,
    "moveInItemId" TEXT,
    "workOrderId" TEXT,
    "workOrderCode" TEXT,
    "depositClaimId" TEXT,
    "claimAmount" DECIMAL(12,2),

    CONSTRAINT "InspectionItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionMeter" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "type" "InspectionMeterType" NOT NULL,
    "meterNumber" TEXT,
    "reading" DECIMAL(14,3),

    CONSTRAINT "InspectionMeter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionKey" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "count" INTEGER,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "InspectionKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionPhoto" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "itemId" TEXT,
    "meterId" TEXT,
    "fileName" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "uploadedById" TEXT,
    "uploadedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InspectionPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionSignature" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "party" "InspectionParty" NOT NULL,
    "name" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedById" TEXT,
    "recordedByName" TEXT NOT NULL,

    CONSTRAINT "InspectionSignature_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DepositClaim" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceCode" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "dismissedAt" TIMESTAMP(3),
    "dismissedBy" TEXT,
    "dismissReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DepositClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_ServiceBuildings" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_ServiceBuildings_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "Rating_companyId_createdAt_idx" ON "Rating"("companyId", "createdAt");

-- CreateIndex
CREATE INDEX "Rating_companyId_handledAt_stars_idx" ON "Rating"("companyId", "handledAt", "stars");

-- CreateIndex
CREATE INDEX "Rating_buildingId_idx" ON "Rating"("buildingId");

-- CreateIndex
CREATE INDEX "Rating_vendorId_idx" ON "Rating"("vendorId");

-- CreateIndex
CREATE UNIQUE INDEX "Rating_sourceType_sourceId_key" ON "Rating"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "RatingStaff_staffId_idx" ON "RatingStaff"("staffId");

-- CreateIndex
CREATE UNIQUE INDEX "RatingStaff_ratingId_staffId_key" ON "RatingStaff"("ratingId", "staffId");

-- CreateIndex
CREATE INDEX "Service_companyId_status_idx" ON "Service"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Service_companyId_code_key" ON "Service"("companyId", "code");

-- CreateIndex
CREATE INDEX "ServiceRequest_serviceId_startsAt_idx" ON "ServiceRequest"("serviceId", "startsAt");

-- CreateIndex
CREATE INDEX "ServiceRequest_companyId_status_day_idx" ON "ServiceRequest"("companyId", "status", "day");

-- CreateIndex
CREATE INDEX "ServiceRequest_buildingId_idx" ON "ServiceRequest"("buildingId");

-- CreateIndex
CREATE INDEX "ServiceRequest_unitId_idx" ON "ServiceRequest"("unitId");

-- CreateIndex
CREATE INDEX "ServiceRequest_residentId_idx" ON "ServiceRequest"("residentId");

-- CreateIndex
CREATE INDEX "ServiceRequest_staffId_idx" ON "ServiceRequest"("staffId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceRequest_companyId_code_key" ON "ServiceRequest"("companyId", "code");

-- CreateIndex
CREATE INDEX "ServiceRequestPhoto_requestId_idx" ON "ServiceRequestPhoto"("requestId");

-- CreateIndex
CREATE INDEX "ServiceRequestEvent_requestId_at_idx" ON "ServiceRequestEvent"("requestId", "at");

-- CreateIndex
CREATE INDEX "Inspection_companyId_status_kind_idx" ON "Inspection"("companyId", "status", "kind");

-- CreateIndex
CREATE INDEX "Inspection_unitId_kind_status_idx" ON "Inspection"("unitId", "kind", "status");

-- CreateIndex
CREATE INDEX "Inspection_buildingId_idx" ON "Inspection"("buildingId");

-- CreateIndex
CREATE INDEX "Inspection_residentId_idx" ON "Inspection"("residentId");

-- CreateIndex
CREATE UNIQUE INDEX "Inspection_companyId_code_key" ON "Inspection"("companyId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "Inspection_one_per_stay_and_kind" ON "Inspection"("stayId", "kind") WHERE ("cancelledAt" IS NULL);

-- CreateIndex
CREATE INDEX "InspectionItem_inspectionId_sortOrder_idx" ON "InspectionItem"("inspectionId", "sortOrder");

-- CreateIndex
CREATE INDEX "InspectionItem_moveInItemId_idx" ON "InspectionItem"("moveInItemId");

-- CreateIndex
CREATE UNIQUE INDEX "InspectionMeter_inspectionId_type_key" ON "InspectionMeter"("inspectionId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "InspectionKey_inspectionId_name_key" ON "InspectionKey"("inspectionId", "name");

-- CreateIndex
CREATE INDEX "InspectionPhoto_inspectionId_idx" ON "InspectionPhoto"("inspectionId");

-- CreateIndex
CREATE INDEX "InspectionPhoto_itemId_idx" ON "InspectionPhoto"("itemId");

-- CreateIndex
CREATE INDEX "InspectionPhoto_meterId_idx" ON "InspectionPhoto"("meterId");

-- CreateIndex
CREATE UNIQUE INDEX "InspectionSignature_inspectionId_party_key" ON "InspectionSignature"("inspectionId", "party");

-- CreateIndex
CREATE INDEX "DepositClaim_companyId_idx" ON "DepositClaim"("companyId");

-- CreateIndex
CREATE INDEX "DepositClaim_contractId_idx" ON "DepositClaim"("contractId");

-- CreateIndex
CREATE UNIQUE INDEX "DepositClaim_sourceType_sourceId_key" ON "DepositClaim"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "_ServiceBuildings_B_index" ON "_ServiceBuildings"("B");

-- CreateIndex
CREATE INDEX "DepositDeduction_claimId_idx" ON "DepositDeduction"("claimId");

-- AddForeignKey
ALTER TABLE "DepositDeduction" ADD CONSTRAINT "DepositDeduction_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "DepositClaim"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rating" ADD CONSTRAINT "Rating_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rating" ADD CONSTRAINT "Rating_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rating" ADD CONSTRAINT "Rating_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rating" ADD CONSTRAINT "Rating_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RatingStaff" ADD CONSTRAINT "RatingStaff_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RatingStaff" ADD CONSTRAINT "RatingStaff_ratingId_fkey" FOREIGN KEY ("ratingId") REFERENCES "Rating"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RatingStaff" ADD CONSTRAINT "RatingStaff_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Service" ADD CONSTRAINT "Service_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestPhoto" ADD CONSTRAINT "ServiceRequestPhoto_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestPhoto" ADD CONSTRAINT "ServiceRequestPhoto_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestEvent" ADD CONSTRAINT "ServiceRequestEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestEvent" ADD CONSTRAINT "ServiceRequestEvent_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_stayId_fkey" FOREIGN KEY ("stayId") REFERENCES "ResidentStay"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionItem" ADD CONSTRAINT "InspectionItem_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionItem" ADD CONSTRAINT "InspectionItem_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionItem" ADD CONSTRAINT "InspectionItem_moveInItemId_fkey" FOREIGN KEY ("moveInItemId") REFERENCES "InspectionItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionMeter" ADD CONSTRAINT "InspectionMeter_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionMeter" ADD CONSTRAINT "InspectionMeter_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionKey" ADD CONSTRAINT "InspectionKey_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionKey" ADD CONSTRAINT "InspectionKey_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionPhoto" ADD CONSTRAINT "InspectionPhoto_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionPhoto" ADD CONSTRAINT "InspectionPhoto_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionPhoto" ADD CONSTRAINT "InspectionPhoto_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InspectionItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionPhoto" ADD CONSTRAINT "InspectionPhoto_meterId_fkey" FOREIGN KEY ("meterId") REFERENCES "InspectionMeter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionSignature" ADD CONSTRAINT "InspectionSignature_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionSignature" ADD CONSTRAINT "InspectionSignature_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "Inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositClaim" ADD CONSTRAINT "DepositClaim_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositClaim" ADD CONSTRAINT "DepositClaim_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_ServiceBuildings" ADD CONSTRAINT "_ServiceBuildings_A_fkey" FOREIGN KEY ("A") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_ServiceBuildings" ADD CONSTRAINT "_ServiceBuildings_B_fkey" FOREIGN KEY ("B") REFERENCES "Service"("id") ON DELETE CASCADE ON UPDATE CASCADE;
