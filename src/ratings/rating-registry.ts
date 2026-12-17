/**
 * File: src/ratings/rating-registry.ts
 * Purpose: What residents can rate (CORE, Step 43, same pattern as HistoryRegistry): each module registers its jobs when it starts —
 *          maintenance: work orders made from a resident's request · services: service requests. A source whose module the company
 *          doesn't have is not asked; its old ratings stay. Core never imports module code.
 */
import { Injectable } from "@nestjs/common";
import type { RatingSource } from "../generated/prisma/client.js";

// A job as the ratings need it; the facts are copied on the rating
export type RateableJob = {
    id: string;
    code: string; // WO-000123 / SRV-000045
    title: string;
    doneAt: Date | null; // null = not done (yet, or reopened)
    buildingId: string;
    unitId: string | null;
    residentId: string | null; // who asked for it
    staff: { id: string; name: string }[];
    vendor: { id: string; name: string } | null;
    category: { id: string | null; name: string } | null;
    service: { id: string; name: string } | null;
};

export interface RatingJobs {
    readonly source: RatingSource;
    readonly module: string;
    find(companyId: string, id: string): Promise<RateableJob | null>;
    // Done jobs of one resident since a moment (= the ones that may still wait for a rating)
    doneSince(companyId: string, residentId: string, since: Date): Promise<RateableJob[]>;
}

@Injectable()
export class RatingRegistry {
    private readonly sources = new Map<RatingSource, RatingJobs>();

    register(jobs: RatingJobs) {
        this.sources.set(jobs.source, jobs);
    }

    forModules(activeModules: readonly string[]): RatingJobs[] {
        return [...this.sources.values()].filter((s) => activeModules.includes(s.module));
    }
}
