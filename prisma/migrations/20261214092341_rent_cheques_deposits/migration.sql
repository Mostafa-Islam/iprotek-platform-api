-- CreateEnum
CREATE TYPE "RentInstallmentStatus" AS ENUM ('DUE', 'PART_PAID', 'PAID', 'WAIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RentPaymentMethod" AS ENUM ('CASH', 'BANK_TRANSFER', 'CHEQUE', 'CARD', 'DEPOSIT');

-- CreateEnum
CREATE TYPE "RentPaymentStatus" AS ENUM ('ACTIVE', 'VOIDED');

-- CreateEnum
CREATE TYPE "RentChequeStatus" AS ENUM ('RECEIVED', 'DEPOSITED', 'CLEARED', 'BOUNCED', 'REPLACED', 'RETURNED_TO_TENANT', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DepositKind" AS ENUM ('BOOKING', 'SECURITY');

-- CreateEnum
CREATE TYPE "DepositStatus" AS ENUM ('HELD', 'MOVED', 'SETTLED', 'FORFEITED');

-- CreateEnum
CREATE TYPE "DepositEntryType" AS ENUM ('RECEIVED', 'MOVED_IN', 'MOVED_OUT', 'DEDUCTED', 'REFUNDED', 'FORFEITED', 'REVERSED');

-- CreateEnum
CREATE TYPE "DepositSettlementStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "DepositDeductionKind" AS ENUM ('UNPAID_RENT', 'DAMAGE', 'CLEANING', 'UTILITIES', 'OTHER');

-- AlterEnum
ALTER TYPE "LeasingEventType" ADD VALUE 'RENT';

-- CreateTable
CREATE TABLE "RentInstallment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "dueDate" DATE NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "paidAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "waivedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" "RentInstallmentStatus" NOT NULL DEFAULT 'DUE',
    "settledBefore" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "closedById" TEXT,
    "closedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentInstallment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentPayment" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "receivedOn" DATE NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" "RentPaymentMethod" NOT NULL,
    "reference" TEXT,
    "notes" TEXT,
    "status" "RentPaymentStatus" NOT NULL DEFAULT 'ACTIVE',
    "chequeId" TEXT,
    "settlementId" TEXT,
    "voidReason" TEXT,
    "voidedById" TEXT,
    "voidedByName" TEXT,
    "voidedAt" TIMESTAMP(3),
    "recordedById" TEXT,
    "recordedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentAllocation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "installmentId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "note" TEXT,
    "actorId" TEXT,
    "actorName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RentAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentCheque" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "installmentNumber" INTEGER NOT NULL,
    "installmentId" TEXT,
    "chequeNumber" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "drawerName" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "chequeDate" DATE NOT NULL,
    "status" "RentChequeStatus" NOT NULL DEFAULT 'RECEIVED',
    "receivedOn" DATE NOT NULL,
    "depositedOn" DATE,
    "clearedOn" DATE,
    "bouncedOn" DATE,
    "bounceReason" TEXT,
    "bankCharge" DECIMAL(12,2),
    "closedOn" DATE,
    "closeNote" TEXT,
    "notes" TEXT,
    "replacesId" TEXT,
    "recordedById" TEXT,
    "recordedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RentCheque_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Deposit" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" "DepositKind" NOT NULL,
    "offerId" TEXT,
    "contractId" TEXT,
    "heldAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" "DepositStatus" NOT NULL DEFAULT 'HELD',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Deposit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DepositEntry" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "depositId" TEXT NOT NULL,
    "type" "DepositEntryType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "onDate" DATE NOT NULL,
    "method" "RentPaymentMethod",
    "reference" TEXT,
    "relatedCode" TEXT,
    "note" TEXT,
    "reversesId" TEXT,
    "actorId" TEXT,
    "actorName" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DepositEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DepositSettlement" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "depositId" TEXT NOT NULL,
    "status" "DepositSettlementStatus" NOT NULL DEFAULT 'REQUESTED',
    "heldAmount" DECIMAL(12,2) NOT NULL,
    "deductionTotal" DECIMAL(12,2) NOT NULL,
    "refundAmount" DECIMAL(12,2) NOT NULL,
    "notes" TEXT,
    "requestedById" TEXT,
    "requestedByName" TEXT NOT NULL,
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "refundedOn" DATE,
    "method" "RentPaymentMethod",
    "reference" TEXT,
    "refundedById" TEXT,
    "refundedByName" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DepositSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DepositDeduction" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "kind" "DepositDeductionKind" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "workOrderCode" TEXT,

    CONSTRAINT "DepositDeduction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentReceipt" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "paymentId" TEXT,
    "depositEntryId" TEXT,
    "payerName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RentReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RentInstallment_companyId_status_dueDate_idx" ON "RentInstallment"("companyId", "status", "dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "RentInstallment_contractId_number_key" ON "RentInstallment"("contractId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "RentPayment_chequeId_key" ON "RentPayment"("chequeId");

-- CreateIndex
CREATE UNIQUE INDEX "RentPayment_settlementId_key" ON "RentPayment"("settlementId");

-- CreateIndex
CREATE INDEX "RentPayment_companyId_receivedOn_idx" ON "RentPayment"("companyId", "receivedOn");

-- CreateIndex
CREATE INDEX "RentPayment_contractId_receivedOn_idx" ON "RentPayment"("contractId", "receivedOn");

-- CreateIndex
CREATE INDEX "RentAllocation_paymentId_idx" ON "RentAllocation"("paymentId");

-- CreateIndex
CREATE INDEX "RentAllocation_installmentId_idx" ON "RentAllocation"("installmentId");

-- CreateIndex
CREATE UNIQUE INDEX "RentCheque_replacesId_key" ON "RentCheque"("replacesId");

-- CreateIndex
CREATE INDEX "RentCheque_companyId_status_chequeDate_idx" ON "RentCheque"("companyId", "status", "chequeDate");

-- CreateIndex
CREATE INDEX "RentCheque_contractId_idx" ON "RentCheque"("contractId");

-- CreateIndex
CREATE INDEX "RentCheque_installmentId_idx" ON "RentCheque"("installmentId");

-- CreateIndex
CREATE UNIQUE INDEX "Deposit_offerId_key" ON "Deposit"("offerId");

-- CreateIndex
CREATE UNIQUE INDEX "Deposit_contractId_key" ON "Deposit"("contractId");

-- CreateIndex
CREATE INDEX "Deposit_companyId_status_idx" ON "Deposit"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DepositEntry_reversesId_key" ON "DepositEntry"("reversesId");

-- CreateIndex
CREATE INDEX "DepositEntry_depositId_at_idx" ON "DepositEntry"("depositId", "at");

-- CreateIndex
CREATE INDEX "DepositSettlement_companyId_status_idx" ON "DepositSettlement"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DepositSettlement_one_open_per_deposit" ON "DepositSettlement"("depositId") WHERE ("closedAt" IS NULL);

-- CreateIndex
CREATE INDEX "DepositDeduction_settlementId_idx" ON "DepositDeduction"("settlementId");

-- CreateIndex
CREATE UNIQUE INDEX "RentReceipt_paymentId_key" ON "RentReceipt"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "RentReceipt_depositEntryId_key" ON "RentReceipt"("depositEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "RentReceipt_companyId_code_key" ON "RentReceipt"("companyId", "code");

-- AddForeignKey
ALTER TABLE "RentInstallment" ADD CONSTRAINT "RentInstallment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentInstallment" ADD CONSTRAINT "RentInstallment_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentPayment" ADD CONSTRAINT "RentPayment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentPayment" ADD CONSTRAINT "RentPayment_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentPayment" ADD CONSTRAINT "RentPayment_chequeId_fkey" FOREIGN KEY ("chequeId") REFERENCES "RentCheque"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentPayment" ADD CONSTRAINT "RentPayment_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "DepositSettlement"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentAllocation" ADD CONSTRAINT "RentAllocation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentAllocation" ADD CONSTRAINT "RentAllocation_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "RentPayment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentAllocation" ADD CONSTRAINT "RentAllocation_installmentId_fkey" FOREIGN KEY ("installmentId") REFERENCES "RentInstallment"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentCheque" ADD CONSTRAINT "RentCheque_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentCheque" ADD CONSTRAINT "RentCheque_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentCheque" ADD CONSTRAINT "RentCheque_installmentId_fkey" FOREIGN KEY ("installmentId") REFERENCES "RentInstallment"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentCheque" ADD CONSTRAINT "RentCheque_replacesId_fkey" FOREIGN KEY ("replacesId") REFERENCES "RentCheque"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "LeaseOffer"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deposit" ADD CONSTRAINT "Deposit_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "Contract"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositEntry" ADD CONSTRAINT "DepositEntry_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositEntry" ADD CONSTRAINT "DepositEntry_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "Deposit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositEntry" ADD CONSTRAINT "DepositEntry_reversesId_fkey" FOREIGN KEY ("reversesId") REFERENCES "DepositEntry"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositSettlement" ADD CONSTRAINT "DepositSettlement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositSettlement" ADD CONSTRAINT "DepositSettlement_depositId_fkey" FOREIGN KEY ("depositId") REFERENCES "Deposit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositDeduction" ADD CONSTRAINT "DepositDeduction_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DepositDeduction" ADD CONSTRAINT "DepositDeduction_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "DepositSettlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentReceipt" ADD CONSTRAINT "RentReceipt_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentReceipt" ADD CONSTRAINT "RentReceipt_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "RentPayment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentReceipt" ADD CONSTRAINT "RentReceipt_depositEntryId_fkey" FOREIGN KEY ("depositEntryId") REFERENCES "DepositEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;
