/*
  Warnings:

  - A unique constraint covering the columns `[brandKey]` on the table `Company` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "WorkRequestKind" AS ENUM ('PROBLEM', 'ENQUIRY');

-- CreateEnum
CREATE TYPE "WorkRequestSource" AS ENUM ('PORTAL', 'OFFICE', 'ASSISTANT', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('PUSH', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "NotificationDeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "PrivilegeCardSource" AS ENUM ('AUTO', 'MANUAL');

-- CreateEnum
CREATE TYPE "PartnerCategory" AS ENUM ('DINING', 'SHOPPING', 'HEALTH', 'FITNESS', 'BEAUTY', 'ENTERTAINMENT', 'HOME_SERVICES', 'OTHER');

-- CreateEnum
CREATE TYPE "ClassKind" AS ENUM ('GYM', 'YOGA', 'KIDS', 'SWIMMING', 'OTHER');

-- CreateEnum
CREATE TYPE "ClassRepeat" AS ENUM ('ONCE', 'WEEKLY');

-- CreateEnum
CREATE TYPE "ClassBookingStatus" AS ENUM ('BOOKED', 'WAITLISTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "KnowledgeKind" AS ENUM ('FAQ', 'FILE');

-- CreateEnum
CREATE TYPE "AssistantChannel" AS ENUM ('APP', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "AssistantRole" AS ENUM ('RESIDENT', 'ASSISTANT', 'SYSTEM');

-- CreateEnum
CREATE TYPE "AssistantActionStatus" AS ENUM ('PENDING', 'RUNNING', 'DONE', 'DECLINED', 'EXPIRED', 'FAILED');

-- CreateEnum
CREATE TYPE "WhatsAppDirection" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "WhatsAppMessageStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED');

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "appColor" TEXT,
ADD COLUMN     "appIconFile" TEXT,
ADD COLUMN     "brandKey" UUID NOT NULL DEFAULT gen_random_uuid();

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "locale" TEXT;

-- AlterTable
ALTER TABLE "WorkRequest" ADD COLUMN     "kind" "WorkRequestKind" NOT NULL DEFAULT 'PROBLEM',
ADD COLUMN     "source" "WorkRequestSource" NOT NULL DEFAULT 'PORTAL';

-- CreateTable
CREATE TABLE "CompanySecret" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cipherText" TEXT NOT NULL,
    "updatedById" TEXT,
    "updatedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanySecret_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT,
    "residentId" TEXT,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "titleAr" TEXT,
    "bodyAr" TEXT,
    "href" TEXT,
    "relatedType" TEXT,
    "relatedId" TEXT,
    "dedupeKey" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationDelivery" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "status" "NotificationDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationPreference" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "push" BOOLEAN NOT NULL,
    "whatsapp" BOOLEAN NOT NULL,
    "email" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "device" TEXT,
    "lastSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrivilegeTier" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "color" TEXT NOT NULL,
    "benefits" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "validMonths" INTEGER NOT NULL DEFAULT 12,
    "automatic" BOOLEAN NOT NULL DEFAULT false,
    "autoTypes" "ResidentType"[],
    "autoMinRent" DECIMAL(12,2),
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrivilegeTier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrivilegeCard" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "residentId" TEXT,
    "residentName" TEXT NOT NULL,
    "unitNumber" TEXT NOT NULL,
    "buildingId" TEXT,
    "source" "PrivilegeCardSource" NOT NULL,
    "tokenVersion" INTEGER NOT NULL DEFAULT 1,
    "validFrom" DATE NOT NULL,
    "validUntil" DATE NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrivilegeCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrivilegePartner" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameAr" TEXT,
    "category" "PartnerCategory" NOT NULL,
    "logoStored" TEXT,
    "logoName" TEXT,
    "logoMime" TEXT,
    "contactName" TEXT,
    "contactPhone" TEXT,
    "contactEmail" TEXT,
    "address" TEXT,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "redeemTokenHash" TEXT,
    "redeemTokenAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrivilegePartner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrivilegeOffer" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "titleAr" TEXT,
    "description" TEXT NOT NULL,
    "discountText" TEXT NOT NULL,
    "terms" TEXT,
    "imageStored" TEXT,
    "imageName" TEXT,
    "imageMime" TEXT,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE,
    "maxPerResident" INTEGER,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrivilegeOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OfferRedemption" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "cardId" TEXT NOT NULL,
    "residentId" TEXT,
    "tierName" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OfferRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityClass" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "ClassKind" NOT NULL,
    "title" TEXT NOT NULL,
    "titleAr" TEXT,
    "description" TEXT,
    "instructor" TEXT,
    "buildingId" TEXT,
    "placeUnitId" TEXT,
    "placeText" TEXT NOT NULL,
    "repeat" "ClassRepeat" NOT NULL,
    "weekdays" INTEGER[],
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "startTime" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "capacity" INTEGER NOT NULL,
    "price" DECIMAL(12,2),
    "cutoffHours" INTEGER NOT NULL DEFAULT 0,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunityClass_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClassSession" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "classId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "day" DATE NOT NULL,
    "capacity" INTEGER NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByName" TEXT,
    "cancelReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClassSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClassBooking" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "residentId" TEXT,
    "residentName" TEXT NOT NULL,
    "unitNumber" TEXT NOT NULL,
    "buildingName" TEXT NOT NULL,
    "status" "ClassBookingStatus" NOT NULL,
    "queuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "promotedAt" TIMESTAMP(3),
    "attended" BOOLEAN,
    "price" DECIMAL(12,2),
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClassBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeDocument" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" "KnowledgeKind" NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "fileName" TEXT,
    "storedName" TEXT,
    "mimeType" TEXT,
    "size" INTEGER,
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeChunk" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "text" TEXT NOT NULL,

    CONSTRAINT "KnowledgeChunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantConversation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "channel" "AssistantChannel" NOT NULL,
    "residentId" TEXT,
    "residentName" TEXT NOT NULL,
    "buildingId" TEXT,
    "handedOffAt" TIMESTAMP(3),
    "workRequestId" TEXT,
    "workRequestCode" TEXT,
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssistantConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantMessage" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "role" "AssistantRole" NOT NULL,
    "text" TEXT NOT NULL,
    "model" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheReadTokens" INTEGER NOT NULL DEFAULT 0,
    "toolsUsed" TEXT[],
    "failed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantAction" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "residentId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "details" JSONB NOT NULL,
    "status" "AssistantActionStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "resultId" TEXT,
    "resultCode" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssistantUsage" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "residentId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AssistantUsage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppContact" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "profileName" TEXT,
    "residentId" TEXT,
    "staffId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'IDLE',
    "stateData" JSONB NOT NULL DEFAULT '{}',
    "stateAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastInboundAt" TIMESTAMP(3),
    "needsReply" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppMessage" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "direction" "WhatsAppDirection" NOT NULL,
    "metaId" TEXT,
    "kind" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "payload" JSONB,
    "mediaStored" TEXT,
    "mediaMime" TEXT,
    "status" "WhatsAppMessageStatus" NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "error" TEXT,
    "workRequestId" TEXT,
    "workRequestCode" TEXT,
    "sentById" TEXT,
    "sentByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_PrivilegeTierBuildings" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_PrivilegeTierBuildings_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_PrivilegeOfferTiers" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_PrivilegeOfferTiers_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_CommunityClassTiers" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_CommunityClassTiers_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompanySecret_companyId_name_key" ON "CompanySecret"("companyId", "name");

-- CreateIndex
CREATE INDEX "Notification_userId_readAt_createdAt_idx" ON "Notification"("userId", "readAt", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_residentId_idx" ON "Notification"("residentId");

-- CreateIndex
CREATE INDEX "Notification_relatedType_relatedId_idx" ON "Notification"("relatedType", "relatedId");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_companyId_dedupeKey_key" ON "Notification"("companyId", "dedupeKey");

-- CreateIndex
CREATE INDEX "NotificationDelivery_companyId_idx" ON "NotificationDelivery"("companyId");

-- CreateIndex
CREATE INDEX "NotificationDelivery_status_nextAttemptAt_idx" ON "NotificationDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationDelivery_notificationId_channel_key" ON "NotificationDelivery"("notificationId", "channel");

-- CreateIndex
CREATE INDEX "NotificationPreference_companyId_idx" ON "NotificationPreference"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationPreference_userId_type_key" ON "NotificationPreference"("userId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");

-- CreateIndex
CREATE INDEX "PushSubscription_companyId_idx" ON "PushSubscription"("companyId");

-- CreateIndex
CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PrivilegeTier_companyId_name_key" ON "PrivilegeTier"("companyId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "PrivilegeTier_companyId_rank_key" ON "PrivilegeTier"("companyId", "rank");

-- CreateIndex
CREATE INDEX "PrivilegeCard_tierId_idx" ON "PrivilegeCard"("tierId");

-- CreateIndex
CREATE INDEX "PrivilegeCard_buildingId_idx" ON "PrivilegeCard"("buildingId");

-- CreateIndex
CREATE INDEX "PrivilegeCard_companyId_validUntil_idx" ON "PrivilegeCard"("companyId", "validUntil");

-- CreateIndex
CREATE UNIQUE INDEX "PrivilegeCard_companyId_code_key" ON "PrivilegeCard"("companyId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "PrivilegeCard_one_current" ON "PrivilegeCard"("residentId") WHERE ("endedAt" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "PrivilegePartner_redeemTokenHash_key" ON "PrivilegePartner"("redeemTokenHash");

-- CreateIndex
CREATE INDEX "PrivilegePartner_companyId_status_idx" ON "PrivilegePartner"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PrivilegePartner_companyId_code_key" ON "PrivilegePartner"("companyId", "code");

-- CreateIndex
CREATE INDEX "PrivilegeOffer_companyId_status_idx" ON "PrivilegeOffer"("companyId", "status");

-- CreateIndex
CREATE INDEX "PrivilegeOffer_partnerId_idx" ON "PrivilegeOffer"("partnerId");

-- CreateIndex
CREATE INDEX "OfferRedemption_offerId_residentId_idx" ON "OfferRedemption"("offerId", "residentId");

-- CreateIndex
CREATE INDEX "OfferRedemption_companyId_day_idx" ON "OfferRedemption"("companyId", "day");

-- CreateIndex
CREATE INDEX "OfferRedemption_cardId_idx" ON "OfferRedemption"("cardId");

-- CreateIndex
CREATE INDEX "OfferRedemption_residentId_idx" ON "OfferRedemption"("residentId");

-- CreateIndex
CREATE UNIQUE INDEX "OfferRedemption_partnerId_requestKey_key" ON "OfferRedemption"("partnerId", "requestKey");

-- CreateIndex
CREATE INDEX "CommunityClass_companyId_status_idx" ON "CommunityClass"("companyId", "status");

-- CreateIndex
CREATE INDEX "CommunityClass_buildingId_idx" ON "CommunityClass"("buildingId");

-- CreateIndex
CREATE INDEX "CommunityClass_placeUnitId_idx" ON "CommunityClass"("placeUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityClass_companyId_code_key" ON "CommunityClass"("companyId", "code");

-- CreateIndex
CREATE INDEX "ClassSession_companyId_day_idx" ON "ClassSession"("companyId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "ClassSession_classId_startsAt_key" ON "ClassSession"("classId", "startsAt");

-- CreateIndex
CREATE INDEX "ClassBooking_sessionId_status_queuedAt_idx" ON "ClassBooking"("sessionId", "status", "queuedAt");

-- CreateIndex
CREATE INDEX "ClassBooking_companyId_idx" ON "ClassBooking"("companyId");

-- CreateIndex
CREATE INDEX "ClassBooking_residentId_idx" ON "ClassBooking"("residentId");

-- CreateIndex
CREATE UNIQUE INDEX "ClassBooking_one_active" ON "ClassBooking"("sessionId", "residentId") WHERE ("cancelledAt" IS NULL);

-- CreateIndex
CREATE INDEX "KnowledgeDocument_companyId_status_idx" ON "KnowledgeDocument"("companyId", "status");

-- CreateIndex
CREATE INDEX "KnowledgeChunk_companyId_idx" ON "KnowledgeChunk"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeChunk_documentId_position_key" ON "KnowledgeChunk"("documentId", "position");

-- CreateIndex
CREATE INDEX "AssistantConversation_companyId_lastMessageAt_idx" ON "AssistantConversation"("companyId", "lastMessageAt");

-- CreateIndex
CREATE INDEX "AssistantConversation_residentId_lastMessageAt_idx" ON "AssistantConversation"("residentId", "lastMessageAt");

-- CreateIndex
CREATE INDEX "AssistantConversation_buildingId_idx" ON "AssistantConversation"("buildingId");

-- CreateIndex
CREATE INDEX "AssistantMessage_conversationId_createdAt_idx" ON "AssistantMessage"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "AssistantMessage_companyId_createdAt_idx" ON "AssistantMessage"("companyId", "createdAt");

-- CreateIndex
CREATE INDEX "AssistantAction_conversationId_status_idx" ON "AssistantAction"("conversationId", "status");

-- CreateIndex
CREATE INDEX "AssistantAction_companyId_idx" ON "AssistantAction"("companyId");

-- CreateIndex
CREATE INDEX "AssistantAction_residentId_idx" ON "AssistantAction"("residentId");

-- CreateIndex
CREATE INDEX "AssistantUsage_companyId_day_idx" ON "AssistantUsage"("companyId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "AssistantUsage_residentId_day_key" ON "AssistantUsage"("residentId", "day");

-- CreateIndex
CREATE INDEX "WhatsAppContact_companyId_needsReply_idx" ON "WhatsAppContact"("companyId", "needsReply");

-- CreateIndex
CREATE INDEX "WhatsAppContact_residentId_idx" ON "WhatsAppContact"("residentId");

-- CreateIndex
CREATE INDEX "WhatsAppContact_staffId_idx" ON "WhatsAppContact"("staffId");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppContact_companyId_phone_key" ON "WhatsAppContact"("companyId", "phone");

-- CreateIndex
CREATE INDEX "WhatsAppMessage_contactId_createdAt_idx" ON "WhatsAppMessage"("contactId", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsAppMessage_status_nextAttemptAt_idx" ON "WhatsAppMessage"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppMessage_companyId_metaId_key" ON "WhatsAppMessage"("companyId", "metaId");

-- CreateIndex
CREATE INDEX "_PrivilegeTierBuildings_B_index" ON "_PrivilegeTierBuildings"("B");

-- CreateIndex
CREATE INDEX "_PrivilegeOfferTiers_B_index" ON "_PrivilegeOfferTiers"("B");

-- CreateIndex
CREATE INDEX "_CommunityClassTiers_B_index" ON "_CommunityClassTiers"("B");

-- CreateIndex
CREATE UNIQUE INDEX "Company_brandKey_key" ON "Company"("brandKey");

-- AddForeignKey
ALTER TABLE "CompanySecret" ADD CONSTRAINT "CompanySecret_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivilegeTier" ADD CONSTRAINT "PrivilegeTier_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivilegeCard" ADD CONSTRAINT "PrivilegeCard_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivilegeCard" ADD CONSTRAINT "PrivilegeCard_tierId_fkey" FOREIGN KEY ("tierId") REFERENCES "PrivilegeTier"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivilegeCard" ADD CONSTRAINT "PrivilegeCard_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivilegeCard" ADD CONSTRAINT "PrivilegeCard_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivilegePartner" ADD CONSTRAINT "PrivilegePartner_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivilegeOffer" ADD CONSTRAINT "PrivilegeOffer_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrivilegeOffer" ADD CONSTRAINT "PrivilegeOffer_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PrivilegePartner"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRedemption" ADD CONSTRAINT "OfferRedemption_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRedemption" ADD CONSTRAINT "OfferRedemption_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "PrivilegeOffer"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRedemption" ADD CONSTRAINT "OfferRedemption_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PrivilegePartner"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRedemption" ADD CONSTRAINT "OfferRedemption_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "PrivilegeCard"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRedemption" ADD CONSTRAINT "OfferRedemption_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityClass" ADD CONSTRAINT "CommunityClass_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityClass" ADD CONSTRAINT "CommunityClass_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityClass" ADD CONSTRAINT "CommunityClass_placeUnitId_fkey" FOREIGN KEY ("placeUnitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassSession" ADD CONSTRAINT "ClassSession_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassSession" ADD CONSTRAINT "ClassSession_classId_fkey" FOREIGN KEY ("classId") REFERENCES "CommunityClass"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassBooking" ADD CONSTRAINT "ClassBooking_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassBooking" ADD CONSTRAINT "ClassBooking_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ClassSession"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassBooking" ADD CONSTRAINT "ClassBooking_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeDocument" ADD CONSTRAINT "KnowledgeDocument_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeChunk" ADD CONSTRAINT "KnowledgeChunk_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeChunk" ADD CONSTRAINT "KnowledgeChunk_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "KnowledgeDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantConversation" ADD CONSTRAINT "AssistantConversation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantConversation" ADD CONSTRAINT "AssistantConversation_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantConversation" ADD CONSTRAINT "AssistantConversation_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantMessage" ADD CONSTRAINT "AssistantMessage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantMessage" ADD CONSTRAINT "AssistantMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AssistantConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantAction" ADD CONSTRAINT "AssistantAction_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantAction" ADD CONSTRAINT "AssistantAction_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AssistantConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantAction" ADD CONSTRAINT "AssistantAction_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantUsage" ADD CONSTRAINT "AssistantUsage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantUsage" ADD CONSTRAINT "AssistantUsage_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppContact" ADD CONSTRAINT "WhatsAppContact_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppContact" ADD CONSTRAINT "WhatsAppContact_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppContact" ADD CONSTRAINT "WhatsAppContact_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppMessage" ADD CONSTRAINT "WhatsAppMessage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WhatsAppMessage" ADD CONSTRAINT "WhatsAppMessage_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "WhatsAppContact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_PrivilegeTierBuildings" ADD CONSTRAINT "_PrivilegeTierBuildings_A_fkey" FOREIGN KEY ("A") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_PrivilegeTierBuildings" ADD CONSTRAINT "_PrivilegeTierBuildings_B_fkey" FOREIGN KEY ("B") REFERENCES "PrivilegeTier"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_PrivilegeOfferTiers" ADD CONSTRAINT "_PrivilegeOfferTiers_A_fkey" FOREIGN KEY ("A") REFERENCES "PrivilegeOffer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_PrivilegeOfferTiers" ADD CONSTRAINT "_PrivilegeOfferTiers_B_fkey" FOREIGN KEY ("B") REFERENCES "PrivilegeTier"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_CommunityClassTiers" ADD CONSTRAINT "_CommunityClassTiers_A_fkey" FOREIGN KEY ("A") REFERENCES "CommunityClass"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_CommunityClassTiers" ADD CONSTRAINT "_CommunityClassTiers_B_fkey" FOREIGN KEY ("B") REFERENCES "PrivilegeTier"("id") ON DELETE CASCADE ON UPDATE CASCADE;
