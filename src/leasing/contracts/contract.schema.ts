/**
 * File: src/leasing/contracts/contract.schema.ts
 * Purpose: Rules for the contract routes (Step 38).
 *          - create: TENANT_LEASE from an ACCEPTED offer (terms come from the offer) or entered directly (one unit; an
 *            existing current Master Tenant may be chosen as the resident — onboarding leases that already run), or
 *            MANAGEMENT (owner ↔ the FM company: building, units (none = whole building), fee % or fixed, services)
 *          - update: DRAFT = every term; SIGNED / ACTIVE = registration, renewal terms and notes only (the service
 *            decides); the agent and commission also while SIGNED (Step 40)
 *          - sign, activate (move-in date), notice, terminate, close as expired, renew, cancel
 *          - list filters (?expiring=90|60|30|ended — the same rule as expiryInfo, through contractListWhere)
 */
import { z } from "zod";
import { COMMISSION_BASES, COMMISSION_PAYERS } from "../../settings/settings.registry.js";
import { money, note, plainDate, reason, statusList } from "../leasing.schema.js";
import { PAYMENT_FREQUENCIES } from "../offers/offer.schema.js";

export const CONTRACT_KINDS = ["TENANT_LEASE", "MANAGEMENT"] as const;
export const CONTRACT_STATUSES = ["DRAFT", "SIGNED", "ACTIVE", "RENEWED", "TERMINATED", "EXPIRED", "CANCELLED"] as const;
export const FEE_TYPES = ["PERCENT", "FIXED"] as const;
export const EXPIRING_FILTERS = ["90", "60", "30", "ended"] as const;

// What an owner hands to the FM company (management agreements)
export const MANAGEMENT_SERVICES = ["LEASING", "RENT_COLLECTION", "MAINTENANCE", "CLEANING", "SECURITY", "TENANT_RELATIONS", "ACCOUNTING", "UTILITIES"] as const;

const text = (max: number) => z.string().trim().max(max).nullish();

// Fields both kinds share
const common = {
    ownerPartyId: z.uuid("Select the owner / landlord"),
    renewalTerms: note.nullish(),
    noticeMonths: z.int("Whole months").min(0).max(12).optional(), // default: the "leasing" setting
    terms: note.nullish(),
    registrationNumber: text(50),
    registrationDate: plainDate.nullish(),
    notes: note.nullish(),
};

// A tenant lease: from an offer (offerId → its unit, rent, dates…) or with the terms typed in
const leaseSchema = z
    .object({
        kind: z.literal("TENANT_LEASE"),
        ...common,
        offerId: z.uuid().nullish(),
        tenantPartyId: z.uuid().nullish(), // from an offer: default = the enquiry's party
        residentId: z.uuid().nullish(), // an existing current Master Tenant of the unit (no new resident on activation)
        unitId: z.uuid().nullish(),
        monthlyRent: money.nullish(),
        paymentFrequency: z.enum(PAYMENT_FREQUENCIES).nullish(),
        chequeCount: z.int().min(1).max(60).nullish(),
        depositAmount: money.nullish(),
        freeMonths: z.int().min(0).max(12).nullish(),
        startDate: plainDate.nullish(),
        endDate: plainDate.nullish(),
        agentPartyId: z.uuid().nullish(), // an agent / broker (party with isAgent) → a commission on activation (Step 40)
        commissionBasis: z.enum(COMMISSION_BASES).nullish(), // none = the "leasing" setting
        commissionValue: z.number("Enter the commission").min(0, "0 or more").max(100, "At most 100").multipleOf(0.01, "At most 2 decimals").nullish(),
        commissionPayer: z.enum(COMMISSION_PAYERS).nullish(),
    })
    .superRefine((d, ctx) => {
        if (d.offerId) return; // the terms come from the offer
        // The tenant: a party, or an existing current Master Tenant of the unit (its party is made from the resident)
        if (!d.tenantPartyId && !d.residentId) ctx.addIssue({ code: "custom", path: ["tenantPartyId"], message: "Select the tenant or an existing Master Tenant" });
        const need: [keyof typeof d, string][] = [
            ["unitId", "Select the unit"],
            ["monthlyRent", "Enter the monthly rent"],
            ["paymentFrequency", "Select how often rent is paid"],
            ["chequeCount", "Enter the number of cheques"],
            ["startDate", "Enter the start date"],
            ["endDate", "Enter the end date"],
        ];
        for (const [path, message] of need) if (d[path] === null || d[path] === undefined) ctx.addIssue({ code: "custom", path: [path], message });
    });

// An owner management agreement (owner ↔ the FM company)
const managementSchema = z
    .object({
        kind: z.literal("MANAGEMENT"),
        ...common,
        buildingId: z.uuid("Select the building"),
        unitIds: z.array(z.uuid()).max(500).default([]), // none = the whole building
        startDate: plainDate,
        endDate: plainDate,
        feeType: z.enum(FEE_TYPES),
        feeValue: money,
        paymentFrequency: z.enum(PAYMENT_FREQUENCIES),
        services: z.array(z.enum(MANAGEMENT_SERVICES)).min(1, "Pick at least one service"),
    })
    .refine((d) => d.feeType !== "PERCENT" || d.feeValue <= 100, { path: ["feeValue"], message: "A percentage is at most 100" });

export const createContractSchema = z.discriminatedUnion("kind", [leaseSchema, managementSchema]);

// PATCH /contracts/:id — every field optional; which ones may change depends on the status (service)
export const updateContractSchema = z
    .object({
        ownerPartyId: z.uuid().optional(),
        tenantPartyId: z.uuid().nullish(),
        residentId: z.uuid().nullish(),
        unitIds: z.array(z.uuid()).max(500).optional(), // management: none = whole building; lease: exactly one
        monthlyRent: money.nullish(),
        paymentFrequency: z.enum(PAYMENT_FREQUENCIES).nullish(),
        chequeCount: z.int().min(1).max(60).nullish(),
        depositAmount: money.nullish(),
        freeMonths: z.int().min(0).max(12).optional(),
        feeType: z.enum(FEE_TYPES).nullish(),
        feeValue: money.nullish(),
        services: z.array(z.enum(MANAGEMENT_SERVICES)).optional(),
        agentPartyId: z.uuid().nullish(), // an agent / broker (party with isAgent) → a commission on activation (Step 40)
        commissionBasis: z.enum(COMMISSION_BASES).nullish(), // none = the "leasing" setting
        commissionValue: z.number("Enter the commission").min(0, "0 or more").max(100, "At most 100").multipleOf(0.01, "At most 2 decimals").nullish(),
        commissionPayer: z.enum(COMMISSION_PAYERS).nullish(),
        startDate: plainDate.optional(),
        endDate: plainDate.optional(),
        renewalTerms: common.renewalTerms,
        noticeMonths: common.noticeMonths,
        terms: common.terms,
        registrationNumber: common.registrationNumber,
        registrationDate: common.registrationDate,
        notes: common.notes,
    })
    .refine((d) => d.feeType !== "PERCENT" || d.feeValue === null || d.feeValue === undefined || d.feeValue <= 100, {
        path: ["feeValue"],
        message: "A percentage is at most 100",
    });

export const signContractSchema = z.object({
    signedOn: plainDate,
    registrationNumber: text(50),
    registrationDate: plainDate.nullish(),
});

// Move-in (lease) / start (agreement): default = today
export const activateContractSchema = z.object({ moveInDate: plainDate.optional() });

export const noticeSchema = z.object({ noticeGivenOn: plainDate, plannedEndDate: plainDate, reason });

export const terminateSchema = z.object({ endedOn: plainDate, reason });

// Close as expired: default = the (planned) end date
export const expireSchema = z.object({ endedOn: plainDate.optional(), note: note.nullish() });

// A renewal: a new linked DRAFT starting the day after; terms copied unless given
export const renewSchema = z.object({
    termMonths: z.int().min(1).max(120).optional(), // default: the same length as now
    monthlyRent: money.nullish(),
    feeValue: money.nullish(),
});

// GET /contracts?kind=&status=A,B&buildingId=&unitId=&partyId=&expiring=90|60|30|ended&search=
export const contractFilterSchema = z.object({
    kind: z.enum(CONTRACT_KINDS).optional(),
    status: statusList(CONTRACT_STATUSES),
    buildingId: z.uuid().optional(),
    unitId: z.uuid().optional(),
    partyId: z.uuid().optional(), // owner or tenant
    expiring: z.enum(EXPIRING_FILTERS).optional(),
    search: z.string().trim().max(100).optional(),
});

export type CreateContractDto = z.infer<typeof createContractSchema>;
export type LeaseContractDto = z.infer<typeof leaseSchema>;
export type ManagementContractDto = z.infer<typeof managementSchema>;
export type UpdateContractDto = z.infer<typeof updateContractSchema>;
export type SignContractDto = z.infer<typeof signContractSchema>;
export type ActivateContractDto = z.infer<typeof activateContractSchema>;
export type NoticeDto = z.infer<typeof noticeSchema>;
export type TerminateDto = z.infer<typeof terminateSchema>;
export type ExpireDto = z.infer<typeof expireSchema>;
export type RenewDto = z.infer<typeof renewSchema>;
export type ContractFilterDto = z.infer<typeof contractFilterSchema>;
