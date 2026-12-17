/**
 * File: src/module-links/module-links.ts
 * Purpose: How one module asks another one for something (CORE, Step 43) without importing it — same idea as HistoryRegistry: a
 *          module registers what it offers when it starts; the asker gets null when the company doesn't have that module.
 *          - maintenance offers: the vendor list, the work-order categories, a new work order, a new work request
 *          - leasing offers: a proposed deposit deduction (no money moves: it is a suggested line of the settlement)
 *          The offering module applies its OWN rules, permissions and audit rows.
 */
import { Injectable } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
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
}

type Links = { maintenance: MaintenanceLink; leasing: LeasingLink };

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
