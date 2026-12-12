-- CreateEnum
CREATE TYPE "AppointmentStatus" AS ENUM ('TO_BOOK', 'PROPOSED', 'CONFIRMED', 'DONE', 'NO_ACCESS', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AppointmentEventType" AS ENUM ('CREATED', 'PROPOSED', 'RESCHEDULED', 'CONFIRMED', 'CHANGE_REQUESTED', 'CONTACT_CHANGED', 'DONE', 'NO_ACCESS', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AppointmentActorType" AS ENUM ('OFFICE', 'RESIDENT', 'SYSTEM');

-- AlterTable
ALTER TABLE "PpmPlan" ADD COLUMN     "needsAppointment" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "Appointment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "contactResidentId" TEXT,
    "contactName" TEXT,
    "status" "AppointmentStatus" NOT NULL DEFAULT 'TO_BOOK',
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "notes" TEXT,
    "residentNote" TEXT,
    "changeRequested" BOOLEAN NOT NULL DEFAULT false,
    "outcomeNote" TEXT,
    "rescheduleCount" INTEGER NOT NULL DEFAULT 0,
    "bookedById" TEXT,
    "bookedByName" TEXT,
    "bookedAt" TIMESTAMP(3),
    "confirmedById" TEXT,
    "confirmedByName" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "confirmedVia" "AppointmentActorType",
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Appointment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppointmentEvent" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "type" "AppointmentEventType" NOT NULL,
    "fromStartsAt" TIMESTAMP(3),
    "fromEndsAt" TIMESTAMP(3),
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "note" TEXT,
    "actorType" "AppointmentActorType" NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppointmentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Appointment_companyId_status_idx" ON "Appointment"("companyId", "status");

-- CreateIndex
CREATE INDEX "Appointment_companyId_startsAt_idx" ON "Appointment"("companyId", "startsAt");

-- CreateIndex
CREATE INDEX "Appointment_unitId_createdAt_idx" ON "Appointment"("unitId", "createdAt");

-- CreateIndex
CREATE INDEX "Appointment_buildingId_idx" ON "Appointment"("buildingId");

-- CreateIndex
CREATE UNIQUE INDEX "Appointment_one_open_per_work_order" ON "Appointment"("workOrderId") WHERE ("closedAt" IS NULL);

-- CreateIndex
CREATE INDEX "AppointmentEvent_appointmentId_at_idx" ON "AppointmentEvent"("appointmentId", "at");

-- CreateIndex
CREATE INDEX "AppointmentEvent_companyId_at_idx" ON "AppointmentEvent"("companyId", "at");

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_workOrderId_fkey" FOREIGN KEY ("workOrderId") REFERENCES "WorkOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_contactResidentId_fkey" FOREIGN KEY ("contactResidentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppointmentEvent" ADD CONSTRAINT "AppointmentEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppointmentEvent" ADD CONSTRAINT "AppointmentEvent_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
