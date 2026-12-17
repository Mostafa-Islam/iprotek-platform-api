/**
 * File: src/dashboard/dashboard.service.ts
 * Purpose: Core part of the home dashboard (CORE — never imports module code). Returns only the sections the user
 *          may see (their role's view permissions); a missing section = not allowed:
 *          - locations (buildings.view): buildings, units (units.view), occupancy % (occupancy.ts — same as Buildings)
 *          - people: active residents (residents.view), active staff (staff.view)
 *          - activity (audit-log.view): the last 10 audit rows without logins = page 1 of GET /audit-logs?excludeActions=LOGIN
 *            (AuditLogsService.list); the widget links to "Open audit log" without a count (the page shows logins too)
 *          - documents (residents.view AND resident-documents.view — the numbers link to the residents list): residents with an
 *            expired / expiring document = the list's ?documents=expired|expiring, + the 5 documents that expire first
 *            (ResidentDocumentsService.overview → document-rules.ts, the one expiry rule)
 *          - lowRatings (ratings.view, in scope) = /ratings?view=low-open · toRate (ratings.create) = a resident's jobs still to rate
 *          Counts are company-wide, like the Buildings / Users / Staff lists they link to (those lists have no data
 *          scope yet — when they get it, these numbers switch in the same step, CLAUDE.md to-do).
 */
import { Injectable, NotFoundException } from "@nestjs/common";
import { AuditLogsService } from "../audit/audit-logs.service.js";
import { actorCan, DataScopeService } from "../auth/data-scope.js";
import { occupancyRate } from "../locations/occupancy.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { RatingsService } from "../ratings/ratings.service.js";
import { ResidentDocumentsService } from "../residents/documents/resident-documents.service.js";

// Rows of the "Recent activity" widget
export const ACTIVITY_ROWS = 10;
// Rows of the rating widgets
const RATING_ROWS = 5;

@Injectable()
export class DashboardService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService, // core: permissions of the user (support visits too)
        private readonly auditLogs: AuditLogsService, // core: the audit log list
        private readonly documents: ResidentDocumentsService, // core: resident document alerts
        private readonly ratings: RatingsService, // core: ratings (Step 43)
    ) { }

    // GET /dashboard/core
    async core(companyCode: string, userId: string) {
        const actor = await this.scopes.actor(userId);
        const can = (p: string) => actorCan(actor, p);
        const company = await this.prisma.company.findUnique({ where: { code: companyCode }, select: { id: true } });
        if (!company) throw new NotFoundException("Company not found");
        const companyId = company.id;

        const [locations, people, activity, documents, lowRatings, toRate] = await Promise.all([
            can("buildings.view") ? this.locations(companyId, can("units.view")) : undefined,
            can("residents.view") || can("staff.view") ? this.people(companyId, can("residents.view"), can("staff.view")) : undefined,
            can("audit-log.view") ? this.auditLogs.list(companyCode, { page: 1, pageSize: ACTIVITY_ROWS, excludeActions: ["LOGIN"] }).then((p) => ({ rows: p.rows, total: p.total })) : undefined,
            can("residents.view") && can("resident-documents.view") ? this.documents.overview(companyCode) : undefined,
            can("ratings.view") ? this.ratings.lowOpen(companyCode, actor, RATING_ROWS) : undefined,
            can("ratings.create") ? this.ratings.mine(companyCode, userId).then((m) => ({ total: m.waiting.length, rows: m.waiting.slice(0, RATING_ROWS) })) : undefined,
        ]);
        return { locations, people, activity, documents, lowRatings, toRate };
    }

    // Buildings, units (all, like the Units list) and occupancy of the rentable units (category UNIT)
    private async locations(companyId: string, withUnits: boolean) {
        const [buildings, units, rentable, occupied] = await Promise.all([
            this.prisma.building.count({ where: { companyId } }),
            this.prisma.unit.count({ where: { companyId } }),
            this.prisma.unit.count({ where: { companyId, category: "UNIT" } }),
            this.prisma.unit.count({ where: { companyId, category: "UNIT", occupied: true } }),
        ]);
        return { buildings, units: withUnits ? units : null, occupiedUnits: occupied, rentableUnits: rentable, occupancyRate: occupancyRate(occupied, rentable) };
    }

    // ACTIVE residents / staff (the lists' ?status=ACTIVE)
    private async people(companyId: string, residents: boolean, staff: boolean) {
        const [activeResidents, activeStaff] = await Promise.all([
            residents ? this.prisma.resident.count({ where: { companyId, status: "ACTIVE" } }) : null,
            staff ? this.prisma.staff.count({ where: { companyId, status: "ACTIVE" } }) : null,
        ]);
        return { activeResidents, activeStaff };
    }
}
