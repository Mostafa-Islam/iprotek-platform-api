/**
 * File: src/residents/stay-events.ts
 * Purpose: "Someone moved in / moved out" (CORE, Step 43). ResidentsService announces every stay it opens or closes, INSIDE its
 *          transaction; modules register a listener when they start (Resident Services makes the move-in / move-out form).
 *          A listener that fails makes the move fail too (one transaction). It must use the given tx for every write and have
 *          no effect outside the database. Bulk imports are announced with bulk = true (existing residents, not real moves).
 */
import { Injectable } from "@nestjs/common";
import type { Prisma, ResidentStay } from "../generated/prisma/client.js";

export type StayEvent = {
    kind: "moved-in" | "moved-out";
    companyCode: string;
    stay: ResidentStay; // as it is after the change
    bulk: boolean;
};

export type StayListener = (tx: Prisma.TransactionClient, event: StayEvent) => Promise<void>;

@Injectable()
export class StayEventRegistry {
    private readonly listeners: StayListener[] = [];

    register(listener: StayListener) {
        this.listeners.push(listener);
    }

    // One after the other: they share one transaction
    async announce(tx: Prisma.TransactionClient, event: StayEvent) {
        for (const listener of this.listeners) await listener(tx, event);
    }
}
