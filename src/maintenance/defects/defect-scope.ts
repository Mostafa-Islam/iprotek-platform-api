/**
 * File: src/maintenance/defects/defect-scope.ts
 * Purpose: The data scope and list filters of defects and DLP periods in ONE place (Step 36), in their own file so the
 *          DLP periods service, the dashboard, the report and the history source (Step 36c) use the same code without a
 *          circular import:
 *          - defectScopeFilter: all → every defect · assigned → defects in my buildings ·
 *            own → defects I recorded (login) or reported as staff (my staff record)
 *          - dlpPeriodScopeFilter: all → every period · assigned → my buildings · own → none (periods are office data)
 *          - defectListWhere(): the list filters (status, place, contractor, eligibility, overdue…) — the dashboard counts
 *            with the same function, so its numbers equal the list (CLAUDE.md §3.1-23)
 */
import type { Prisma } from "../../generated/prisma/client.js";
import { scopeWhere, type DataScope } from "../../auth/data-scope.js";
import type { DefectFilterDto } from "./defect.schema.js";
import { CONTRACTOR_STATUSES, OPEN_DEFECT_STATUSES } from "./defect-status.js";

// Data scope → Prisma filter for defects
export const defectScopeFilter = (scope: DataScope): Prisma.DefectWhereInput =>
    scopeWhere<Prisma.DefectWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ userId, staffId }) => ({ OR: [{ reportedById: userId }, ...(staffId ? [{ reporterStaffId: staffId }] : [])] }),
    }) ?? {};

// Data scope → Prisma filter for DLP periods ("own" sees none: technicians don't manage contractor periods)
export const dlpPeriodScopeFilter = (scope: DataScope): Prisma.DlpPeriodWhereInput =>
    scopeWhere<Prisma.DlpPeriodWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: () => ({ id: { in: [] } }),
    }) ?? {};

// Overdue: with the contractor and the target date before today (same rule as isDefectOverdue in defect-rules.ts)
export const overdueWhere = (today: Date): Prisma.DefectWhereInput => ({ status: { in: CONTRACTOR_STATUSES }, targetDate: { lt: today } });

// List filters → Prisma conditions (AND them with the company and the scope). today = the company's today.
export function defectListWhere(filter: Partial<DefectFilterDto>, today: Date): Prisma.DefectWhereInput[] {
    const where: Prisma.DefectWhereInput[] = [];
    if (filter.status) where.push({ status: { in: filter.status } });
    if (filter.open) where.push({ status: { in: OPEN_DEFECT_STATUSES } });
    if (filter.buildingId) where.push({ buildingId: filter.buildingId });
    if (filter.unitId) where.push({ unitId: filter.unitId });
    if (filter.vendorId) where.push({ vendorId: filter.vendorId });
    if (filter.dlpPeriodId) where.push({ dlpPeriodId: filter.dlpPeriodId });
    if (filter.categoryId) where.push({ categoryId: filter.categoryId });
    if (filter.severity) where.push({ severity: filter.severity });
    if (filter.eligibility) where.push({ eligible: filter.eligibility === "pending" ? null : filter.eligibility === "eligible" });
    if (filter.overdue === "true") where.push(overdueWhere(today));
    if (filter.overdue === "false") where.push({ NOT: overdueWhere(today) });
    if (filter.search) {
        const contains = { contains: filter.search, mode: "insensitive" as const };
        where.push({ OR: [{ defectNumber: contains }, { title: contains }, { reporterName: contains }] });
    }
    return where;
}
