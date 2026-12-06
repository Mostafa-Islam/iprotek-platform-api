-- CreateEnum
CREATE TYPE "ResidentType" AS ENUM ('owner', 'member', 'master_tenant', 'tenant_member');

-- CreateTable
CREATE TABLE "Resident" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "type" "ResidentType" NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT NOT NULL,
    "idType" TEXT,
    "idNumber" TEXT,
    "tags" TEXT[],
    "status" "RecordStatus" NOT NULL DEFAULT 'ACTIVE',
    "appMember" BOOLEAN NOT NULL DEFAULT true,
    "moveInDate" DATE,
    "leaseStart" DATE,
    "leaseEnd" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Resident_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Resident_companyId_idx" ON "Resident"("companyId");

-- CreateIndex
CREATE INDEX "Resident_buildingId_idx" ON "Resident"("buildingId");

-- CreateIndex
CREATE INDEX "Resident_unitId_idx" ON "Resident"("unitId");

-- CreateIndex
CREATE UNIQUE INDEX "Resident_companyId_email_key" ON "Resident"("companyId", "email");

-- AddForeignKey
ALTER TABLE "Resident" ADD CONSTRAINT "Resident_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Resident" ADD CONSTRAINT "Resident_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Resident" ADD CONSTRAINT "Resident_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
