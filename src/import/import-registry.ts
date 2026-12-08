/**
 * File: src/import/import-registry.ts
 * Purpose: The list of importers (one per entity). Core importers (units, residents, staff) and module
 *          importers (Maintenance: assets, vendors, parts) register themselves here when the API starts
 *          (onModuleInit), so the core import code never imports module code (CLAUDE.md §3.1).
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import { IMPORT_ENTITIES, type ImportEntityKey, type Importer } from "./import.types.js";

@Injectable()
export class ImportRegistry {
    private readonly importers = new Map<ImportEntityKey, Importer>();

    // Called by each importer when its module starts
    register(importer: Importer) {
        this.importers.set(importer.key, importer);
    }

    // One importer → 404 when its module is not loaded
    get(key: ImportEntityKey): Importer {
        const importer = this.importers.get(key);
        if (!importer) throw new NotFoundException("This import type is not available");
        return importer;
    }

    // All registered importers, in the fixed order of the wizard
    all(): Importer[] {
        return IMPORT_ENTITIES.flatMap((key) => this.importers.get(key) ?? []);
    }
}
