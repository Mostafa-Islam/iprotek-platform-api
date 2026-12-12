-- CreateEnum
CREATE TYPE "ResidentDocumentKind" AS ENUM ('QID', 'PASSPORT', 'LEASE_CONTRACT', 'OWNERSHIP_DEED', 'TENANCY_REGISTRATION', 'OTHER');

-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'DOWNLOAD';

-- CreateTable
CREATE TABLE "ResidentDocument" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "residentId" TEXT NOT NULL,
    "kind" "ResidentDocumentKind" NOT NULL,
    "title" TEXT,
    "fileName" TEXT NOT NULL,
    "storedName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "issueDate" DATE,
    "expiryDate" DATE,
    "stayId" TEXT,
    "uploadedById" TEXT,
    "uploadedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResidentDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ResidentDocument_companyId_expiryDate_idx" ON "ResidentDocument"("companyId", "expiryDate");

-- CreateIndex
CREATE INDEX "ResidentDocument_residentId_idx" ON "ResidentDocument"("residentId");

-- CreateIndex
CREATE INDEX "ResidentDocument_stayId_idx" ON "ResidentDocument"("stayId");

-- AddForeignKey
ALTER TABLE "ResidentDocument" ADD CONSTRAINT "ResidentDocument_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResidentDocument" ADD CONSTRAINT "ResidentDocument_residentId_fkey" FOREIGN KEY ("residentId") REFERENCES "Resident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResidentDocument" ADD CONSTRAINT "ResidentDocument_stayId_fkey" FOREIGN KEY ("stayId") REFERENCES "ResidentStay"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResidentDocument" ADD CONSTRAINT "ResidentDocument_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
