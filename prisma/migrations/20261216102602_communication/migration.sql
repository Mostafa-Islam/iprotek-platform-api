-- CreateEnum
CREATE TYPE "AnnouncementPriority" AS ENUM ('NORMAL', 'IMPORTANT');

-- CreateEnum
CREATE TYPE "AnnouncementStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "NewsletterKind" AS ENUM ('NEWSLETTER', 'MEMO');

-- CreateEnum
CREATE TYPE "NewsletterStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'SENT');

-- CreateEnum
CREATE TYPE "NewsletterEmailResult" AS ENUM ('QUEUED', 'NO_EMAIL', 'EMAIL_OFF');

-- CreateEnum
CREATE TYPE "CommunityEventStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RsvpAnswer" AS ENUM ('GOING', 'NOT_GOING');

-- CreateTable
CREATE TABLE "Audience" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "wholeCompany" BOOLEAN NOT NULL DEFAULT false,
    "residentTypes" "ResidentType"[],

    CONSTRAINT "Audience_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AudienceTarget" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "audienceId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "levelId" TEXT,
    "unitId" TEXT,

    CONSTRAINT "AudienceTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Announcement" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "audienceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "priority" "AnnouncementPriority" NOT NULL DEFAULT 'NORMAL',
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE,
    "status" "AnnouncementStatus" NOT NULL DEFAULT 'DRAFT',
    "imageStored" TEXT,
    "imageName" TEXT,
    "imageMime" TEXT,
    "publishedAt" TIMESTAMP(3),
    "publishedById" TEXT,
    "publishedByName" TEXT,
    "archivedAt" TIMESTAMP(3),
    "archivedById" TEXT,
    "archivedByName" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Announcement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnnouncementRead" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "announcementId" TEXT NOT NULL,
    "residentId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnnouncementRead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Newsletter" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "audienceId" TEXT NOT NULL,
    "kind" "NewsletterKind" NOT NULL DEFAULT 'NEWSLETTER',
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "NewsletterStatus" NOT NULL DEFAULT 'DRAFT',
    "scheduledFor" TIMESTAMP(3),
    "scheduledById" TEXT,
    "scheduledByName" TEXT,
    "scheduleNote" TEXT,
    "sentAt" TIMESTAMP(3),
    "sentById" TEXT,
    "sentByName" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Newsletter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsletterFile" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "newsletterId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "uploadedById" TEXT,
    "uploadedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NewsletterFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsletterRecipient" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "newsletterId" TEXT NOT NULL,
    "residentId" TEXT,
    "residentName" TEXT NOT NULL,
    "residentType" "ResidentType" NOT NULL,
    "buildingName" TEXT NOT NULL,
    "unitNumber" TEXT NOT NULL,
    "emailResult" "NewsletterEmailResult" NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NewsletterRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityEvent" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "audienceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "placeUnitId" TEXT,
    "placeText" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "rsvpEnabled" BOOLEAN NOT NULL DEFAULT false,
    "rsvpDeadline" TIMESTAMP(3),
    "capacity" INTEGER,
    "status" "CommunityEventStatus" NOT NULL DEFAULT 'DRAFT',
    "imageStored" TEXT,
    "imageName" TEXT,
    "imageMime" TEXT,
    "publishedAt" TIMESTAMP(3),
    "publishedById" TEXT,
    "publishedByName" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelledByName" TEXT,
    "cancelReason" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunityEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventRsvp" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "residentId" TEXT NOT NULL,
    "answer" "RsvpAnswer" NOT NULL,
    "guests" INTEGER NOT NULL DEFAULT 0,
    "buildingName" TEXT NOT NULL,
    "unitNumber" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventRsvp_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Audience_companyId_idx" ON "Audience"("companyId");

-- CreateIndex
CREATE INDEX "AudienceTarget_companyId_idx" ON "AudienceTarget"("companyId");

-- CreateIndex
CREATE INDEX "AudienceTarget_audienceId_idx" ON "AudienceTarget"("audienceId");

-- CreateIndex
CREATE INDEX "AudienceTarget_buildingId_idx" ON "AudienceTarget"("buildingId");

-- CreateIndex
CREATE INDEX "AudienceTarget_levelId_idx" ON "AudienceTarget"("levelId");

-- CreateIndex
CREATE INDEX "AudienceTarget_unitId_idx" ON "AudienceTarget"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "Announcement_audienceId_key" ON "Announcement"("audienceId");

-- CreateIndex
CREATE INDEX "Announcement_companyId_status_startsOn_endsOn_idx" ON "Announcement"("companyId", "status", "startsOn", "endsOn");

-- CreateIndex
CREATE INDEX "AnnouncementRead_companyId_idx" ON "AnnouncementRead"("companyId");

-- CreateIndex
CREATE INDEX "AnnouncementRead_residentId_idx" ON "AnnouncementRead"("residentId");

-- CreateIndex
CREATE UNIQUE INDEX "AnnouncementRead_announcementId_residentId_key" ON "AnnouncementRead"("announcementId", "residentId");

-- CreateIndex
CREATE UNIQUE INDEX "Newsletter_audienceId_key" ON "Newsletter"("audienceId");

-- CreateIndex
CREATE INDEX "Newsletter_companyId_status_sentAt_idx" ON "Newsletter"("companyId", "status", "sentAt");

-- CreateIndex
CREATE INDEX "Newsletter_status_scheduledFor_idx" ON "Newsletter"("status", "scheduledFor");

-- CreateIndex
CREATE INDEX "NewsletterFile_companyId_idx" ON "NewsletterFile"("companyId");

-- CreateIndex
CREATE INDEX "NewsletterFile_newsletterId_idx" ON "NewsletterFile"("newsletterId");

-- CreateIndex
CREATE INDEX "NewsletterRecipient_companyId_idx" ON "NewsletterRecipient"("companyId");

-- CreateIndex
CREATE INDEX "NewsletterRecipient_residentId_createdAt_idx" ON "NewsletterRecipient"("residentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "NewsletterRecipient_newsletterId_residentId_key" ON "NewsletterRecipient"("newsletterId", "residentId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityEvent_audienceId_key" ON "CommunityEvent"("audienceId");

-- CreateIndex
CREATE INDEX "CommunityEvent_companyId_status_startsAt_idx" ON "CommunityEvent"("companyId", "status", "startsAt");

-- CreateIndex
CREATE INDEX "CommunityEvent_placeUnitId_idx" ON "CommunityEvent"("placeUnitId");

-- CreateIndex
CREATE INDEX "EventRsvp_companyId_idx" ON "EventRsvp"("companyId");

-- CreateIndex
CREATE INDEX "EventRsvp_residentId_idx" ON "EventRsvp"("residentId");

-- CreateIndex
CREATE UNIQUE INDEX "EventRsvp_eventId_residentId_key" ON "EventRsvp"("eventId", "residentId");

-- AddForeignKey
ALTER TABLE "Audience" ADD CONSTRAINT "Audience_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceTarget" ADD CONSTRAINT "AudienceTarget_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceTarget" ADD CONSTRAINT "AudienceTarget_audienceId_fkey" FOREIGN KEY ("audienceId") REFERENCES "Audience"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceTarget" ADD CONSTRAINT "AudienceTarget_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceTarget" ADD CONSTRAINT "AudienceTarget_levelId_fkey" FOREIGN KEY ("levelId") REFERENCES "Level"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceTarget" ADD CONSTRAINT "AudienceTarget_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Announcement" ADD CONSTRAINT "Announcement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Announcement" ADD CONSTRAINT "Announcement_audienceId_fkey" FOREIGN KEY ("audienceId") REFERENCES "Audience"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnnouncementRead" ADD CONSTRAINT "AnnouncementRead_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnnouncementRead" ADD CONSTRAINT "AnnouncementRead_announcementId_fkey" FOREIGN KEY ("announcementId") REFERENCES "Announcement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnnouncementRead" ADD CONSTRAINT "AnnouncementRead_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Newsletter" ADD CONSTRAINT "Newsletter_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Newsletter" ADD CONSTRAINT "Newsletter_audienceId_fkey" FOREIGN KEY ("audienceId") REFERENCES "Audience"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsletterFile" ADD CONSTRAINT "NewsletterFile_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsletterFile" ADD CONSTRAINT "NewsletterFile_newsletterId_fkey" FOREIGN KEY ("newsletterId") REFERENCES "Newsletter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsletterRecipient" ADD CONSTRAINT "NewsletterRecipient_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsletterRecipient" ADD CONSTRAINT "NewsletterRecipient_newsletterId_fkey" FOREIGN KEY ("newsletterId") REFERENCES "Newsletter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsletterRecipient" ADD CONSTRAINT "NewsletterRecipient_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityEvent" ADD CONSTRAINT "CommunityEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityEvent" ADD CONSTRAINT "CommunityEvent_audienceId_fkey" FOREIGN KEY ("audienceId") REFERENCES "Audience"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityEvent" ADD CONSTRAINT "CommunityEvent_placeUnitId_fkey" FOREIGN KEY ("placeUnitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRsvp" ADD CONSTRAINT "EventRsvp_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRsvp" ADD CONSTRAINT "EventRsvp_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "CommunityEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRsvp" ADD CONSTRAINT "EventRsvp_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE CASCADE ON UPDATE CASCADE;
