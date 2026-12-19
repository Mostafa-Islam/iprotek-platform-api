/**
 * File: src/module-links/module-links.ts
 * Purpose: How one module asks another one for something (CORE, Step 43) without importing it — same idea as HistoryRegistry: a
 *          module registers what it offers when it starts; the asker gets null when the company doesn't have that module.
 *          - maintenance offers: the vendor list, the work-order categories, a new work order, a new work request
 *          - leasing offers: a proposed deposit deduction (no money moves: it is a suggested line of the settlement), the yearly rent of
 *            residents' active leases (Step 44: card tiers)
 *          - facilities offers: the open bookings of a common area (Step 44: clash warning of classes)
 *          - assistant offers: an answer to a resident's message (Step 44: WhatsApp)
 *          The offering module applies its OWN rules, permissions and audit rows.
 */
import { Injectable } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import type { Detail } from "../resident-tools/resident-tools.js";
import type { ResidentHome } from "../residents/resident-home.js";
import { SubscriptionsService } from "../subscriptions/subscriptions.service.js";

type Tx = Prisma.TransactionClient;
type Created = { id: string; code: string };

export type LinkPlace = { buildingId: string; levelId: string | null; unitId: string | null };

export type NewWorkOrder = LinkPlace & { title: string; description: string | null; categoryId: string | null; priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT" | null };

// A request the office sends for a resident: the resident stays the requester and can follow it
export type NewWorkRequest = LinkPlace & {
    companyId: string;
    title: string;
    description: string;
    resident: { id: string; name: string; userId: string | null } | null;
    requesterName: string; // when the resident's record is gone
    // Step 44 (defaults: the office, a problem)
    source?: "OFFICE" | "ASSISTANT" | "WHATSAPP";
    kind?: "PROBLEM" | "ENQUIRY";
    staff?: { id: string; userId: string | null }; // a staff member reported it (WhatsApp) instead of a resident
    photo?: { fileName: string; storedName: string; mimeType: string; size: number }; // already stored and checked
};

export interface MaintenanceLink {
    vendors(companyCode: string): Promise<{ id: string; name: string }[]>; // ACTIVE ones
    workOrderCategories(companyCode: string): Promise<{ id: string; name: string }[]>;
    // Needs work-orders.create (403); afterCreate runs in the same transaction (the caller links its own record)
    createWorkOrder(companyCode: string, userId: string, input: NewWorkOrder, afterCreate: (tx: Tx, created: Created) => Promise<void>): Promise<Created>;
    // Inside the caller's transaction, run by the caller in withCodeRetry(); writes its own audit row
    createWorkRequest(tx: Tx, input: NewWorkRequest): Promise<Created>;
}

export type DeductionProposal = {
    companyId: string;
    unitId: string;
    residentId: string | null;
    sourceType: string; // "inspection-item"
    sourceId: string;
    sourceCode: string; // INS-000012
    reason: string;
    amount: number; // QAR
    by: { userId: string; name: string };
};

export interface LeasingLink {
    // The tenant's lease of this unit must hold a deposit that isn't settled (409). Writes its own audit row
    proposeDeduction(tx: Tx, input: DeductionProposal): Promise<{ id: string; contractCode: string }>;
    // Resident id → QAR per year of their active lease(s); nobody without one
    yearlyRents(companyId: string, residentIds: string[], tx?: Tx): Promise<Map<string, number>>;
}

export type AreaBooking = { code: string; facilityName: string; startsAt: Date; endsAt: Date };

export interface FacilitiesLink {
    // Open bookings of the facility in this common area that overlap one of the windows
    bookingsAt(companyCode: string, areaUnitId: string, windows: { startsAt: Date; endsAt: Date }[]): Promise<AreaBooking[]>;
}

// A resident's message from another channel (WhatsApp, Step 44). homes = matched by the SERVER from the phone number
export type AssistantAsk = {
    companyCode: string;
    homes: ResidentHome[];
    userId: string | null;
    permissions: string[] | null;
    locale: "en" | "ar";
    text: string;
    photo?: { fileName: string; storedName: string; mimeType: string; size: number };
};
export type AssistantReply = { conversationId: string | null; text: string; action: { id: string; tool: string; details: Detail[] } | null };

export interface AssistantLink {
    ready(companyCode: string): Promise<boolean>; // switched on and set up
    answer(input: AssistantAsk): Promise<AssistantReply>;
    // Runs a prepared action after the resident confirmed it (same checks as in the app)
    confirm(input: Omit<AssistantAsk, "text">, conversationId: string, actionId: string): Promise<{ code: string; text: string }>;
}

type Links = { maintenance: MaintenanceLink; leasing: LeasingLink; facilities: FacilitiesLink; assistant: AssistantLink };

@Injectable()
export class ModuleLinks {
    private readonly links: Partial<Links> = {};

    constructor(private readonly subscriptions: SubscriptionsService) { }

    // Called by the offering module when it starts
    register<K extends keyof Links>(module: K, link: Links[K]) {
        this.links[module] = link;
    }

    // null = the company doesn't have the module
    async get<K extends keyof Links>(module: K, companyCode: string): Promise<Links[K] | null> {
        const link = this.links[module] as Links[K] | undefined;
        return link && (await this.subscriptions.hasModule(companyCode, module)) ? link : null;
    }
}
