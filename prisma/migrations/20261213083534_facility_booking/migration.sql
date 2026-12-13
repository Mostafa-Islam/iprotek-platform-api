-- CreateEnum
CREATE TYPE "FacilityKind" AS ENUM ('GYM', 'POOL', 'BBQ', 'HALL', 'COURT', 'MEETING_ROOM', 'PLAYGROUND', 'OTHER');

-- CreateEnum
CREATE TYPE "FacilityBookingMode" AS ENUM ('SLOTS', 'FLEXIBLE');

-- CreateEnum
CREATE TYPE "FacilityBookingStatus" AS ENUM ('REQUESTED', 'CONFIRMED', 'COMPLETED', 'NO_SHOW', 'CANCELLED', 'REJECTED');

-- CreateEnum
CREATE TYPE "FacilityActorType" AS ENUM ('RESIDENT', 'OFFICE', 'SYSTEM');

-- CreateEnum
CREATE TYPE "FacilityBookingEventType" AS ENUM ('CREATED', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED', 'NO_SHOW', 'CLOSURE_FLAGGED', 'CLOSURE_KEPT');

-- CreateTable
CREATE TABLE "Facility" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "kind" "FacilityKind" NOT NULL,
    "buildingId" TEXT NOT NULL,
    "levelId" TEXT,
    "unitId" TEXT,
    "description" TEXT,
    "rulesText" TEXT,
    "capacity" INTEGER NOT NULL,
    "maxGuests" INTEGER NOT NULL DEFAULT 0,
    "mode" "FacilityBookingMode" NOT NULL DEFAULT 'SLOTS',
    "slotMinutes" INTEGER,
    "minMinutes" INTEGER NOT NULL DEFAULT 30,
    "maxMinutes" INTEGER NOT NULL DEFAULT 120,
    "openingHours" JSONB NOT NULL,
    "minNoticeHours" INTEGER NOT NULL DEFAULT 0,
    "maxAdvanceDays" INTEGER NOT NULL DEFAULT 30,
    "cancelCutoffHours" INTEGER NOT NULL DEFAULT 24,
    "maxPerDay" INTEGER,
    "maxPerWeek" INTEGER,
    "allowedTypes" "ResidentType"[],
    "requiresApproval" BOOLEAN NOT NULL DEFAULT false,
    "fee" DECIMAL(12,2),
    "deposit" DECIMAL(12,2),
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Facility_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FacilityPhoto" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "isMain" BOOLEAN NOT NULL DEFAULT false,
    "uploadedById" TEXT,
    "uploadedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FacilityPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FacilityClosure" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT,
    "buildingId" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FacilityClosure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FacilityBooking" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "residentId" TEXT,
    "residentName" TEXT NOT NULL,
    "stayId" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "day" DATE NOT NULL,
    "guests" INTEGER NOT NULL DEFAULT 0,
    "pax" INTEGER NOT NULL,
    "notes" TEXT,
    "officeNotes" TEXT,
    "status" "FacilityBookingStatus" NOT NULL,
    "fee" DECIMAL(12,2),
    "deposit" DECIMAL(12,2),
    "source" "FacilityActorType" NOT NULL,
    "bookedById" TEXT,
    "bookedByName" TEXT NOT NULL,
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "reason" TEXT,
    "rulesOverridden" BOOLEAN NOT NULL DEFAULT false,
    "closureFlag" BOOLEAN NOT NULL DEFAULT false,
    "closureNote" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FacilityBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FacilityBookingEvent" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "type" "FacilityBookingEventType" NOT NULL,
    "note" TEXT,
    "actorType" "FacilityActorType" NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FacilityBookingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FacilityUnitBlock" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "blockedById" TEXT,
    "blockedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FacilityUnitBlock_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Facility_unitId_key" ON "Facility"("unitId");

-- CreateIndex
CREATE INDEX "Facility_companyId_idx" ON "Facility"("companyId");

-- CreateIndex
CREATE INDEX "Facility_buildingId_idx" ON "Facility"("buildingId");

-- CreateIndex
CREATE UNIQUE INDEX "Facility_companyId_code_key" ON "Facility"("companyId", "code");

-- CreateIndex
CREATE INDEX "FacilityPhoto_facilityId_idx" ON "FacilityPhoto"("facilityId");

-- CreateIndex
CREATE UNIQUE INDEX "FacilityPhoto_one_main_photo" ON "FacilityPhoto"("facilityId") WHERE ("isMain" = true);

-- CreateIndex
CREATE INDEX "FacilityClosure_companyId_endsAt_idx" ON "FacilityClosure"("companyId", "endsAt");

-- CreateIndex
CREATE INDEX "FacilityClosure_facilityId_startsAt_idx" ON "FacilityClosure"("facilityId", "startsAt");

-- CreateIndex
CREATE INDEX "FacilityClosure_buildingId_startsAt_idx" ON "FacilityClosure"("buildingId", "startsAt");

-- CreateIndex
CREATE INDEX "FacilityBooking_facilityId_startsAt_idx" ON "FacilityBooking"("facilityId", "startsAt");

-- CreateIndex
CREATE INDEX "FacilityBooking_companyId_status_day_idx" ON "FacilityBooking"("companyId", "status", "day");

-- CreateIndex
CREATE INDEX "FacilityBooking_unitId_day_idx" ON "FacilityBooking"("unitId", "day");

-- CreateIndex
CREATE INDEX "FacilityBooking_buildingId_idx" ON "FacilityBooking"("buildingId");

-- CreateIndex
CREATE UNIQUE INDEX "FacilityBooking_companyId_code_key" ON "FacilityBooking"("companyId", "code");

-- CreateIndex
CREATE INDEX "FacilityBookingEvent_bookingId_at_idx" ON "FacilityBookingEvent"("bookingId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "FacilityUnitBlock_unitId_key" ON "FacilityUnitBlock"("unitId");

-- CreateIndex
CREATE INDEX "FacilityUnitBlock_companyId_idx" ON "FacilityUnitBlock"("companyId");

-- AddForeignKey
ALTER TABLE "Facility" ADD CONSTRAINT "Facility_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Facility" ADD CONSTRAINT "Facility_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Facility" ADD CONSTRAINT "Facility_levelId_fkey" FOREIGN KEY ("levelId") REFERENCES "Level"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Facility" ADD CONSTRAINT "Facility_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityPhoto" ADD CONSTRAINT "FacilityPhoto_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityPhoto" ADD CONSTRAINT "FacilityPhoto_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "Facility"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityClosure" ADD CONSTRAINT "FacilityClosure_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityClosure" ADD CONSTRAINT "FacilityClosure_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "Facility"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityClosure" ADD CONSTRAINT "FacilityClosure_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityBooking" ADD CONSTRAINT "FacilityBooking_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityBooking" ADD CONSTRAINT "FacilityBooking_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "Facility"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityBooking" ADD CONSTRAINT "FacilityBooking_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityBooking" ADD CONSTRAINT "FacilityBooking_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityBooking" ADD CONSTRAINT "FacilityBooking_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityBooking" ADD CONSTRAINT "FacilityBooking_stayId_fkey" FOREIGN KEY ("stayId") REFERENCES "ResidentStay"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityBookingEvent" ADD CONSTRAINT "FacilityBookingEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityBookingEvent" ADD CONSTRAINT "FacilityBookingEvent_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "FacilityBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityUnitBlock" ADD CONSTRAINT "FacilityUnitBlock_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityUnitBlock" ADD CONSTRAINT "FacilityUnitBlock_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
