/**
 * File: src/history/history-registry.ts
 * Purpose: The list of history sources (CORE, same pattern as ImportRegistry). Core sources (residents, record
 *          changes) and module sources (Maintenance: work orders, PPM, requests, assets, parts) register themselves
 *          when the API starts (onModuleInit), so the core history code never imports module code (CLAUDE.md §3.1).
 */
import { Injectable } from "@nestjs/common";
import type { HistorySource } from "./history.types.js";

@Injectable()
export class HistoryRegistry {
    private readonly sources = new Map<string, HistorySource>();

    // Called by each source when its module starts (a second source with the same key replaces the first)
    register(source: HistorySource) {
        this.sources.set(source.key, source);
    }

    // Sources for a company: core ones + those of its active modules
    forModules(activeModules: readonly string[]): HistorySource[] {
        return [...this.sources.values()].filter((s) => !s.module || activeModules.includes(s.module));
    }
}
