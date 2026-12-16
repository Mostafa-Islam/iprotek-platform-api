/**
 * File: src/email/email-registry.ts
 * Purpose: "Is this email still needed?" (CORE, same pattern as HistoryRegistry). A module registers a check for its
 *          relatedType when it starts; the sender asks it just before sending (and before a resend), so a tenant who paid in
 *          the meantime gets no overdue notice. Core never imports module code.
 */
import { Injectable } from "@nestjs/common";

// Why the email isn't needed any more, or null = send it
export type StillNeededCheck = (relatedId: string) => Promise<string | null>;

@Injectable()
export class EmailRegistry {
    private readonly checks = new Map<string, StillNeededCheck>();

    register(relatedType: string, check: StillNeededCheck) {
        this.checks.set(relatedType, check);
    }

    // No check registered → always needed
    async notNeededReason(e: { relatedType: string | null; relatedId: string | null }): Promise<string | null> {
        const check = e.relatedType ? this.checks.get(e.relatedType) : undefined;
        return check && e.relatedId ? check(e.relatedId) : null;
    }
}
