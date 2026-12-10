/**
 * File: src/maintenance/work-orders/work-order-scope.ts
 * Purpose: THE data-scope filter of work orders (all / assigned buildings / own = assigned to my staff record).
 *          In its own file (no service imports) so services that WorkOrdersService itself injects (AssetsService)
 *          can use it without a circular import; work-orders.service.ts re-exports it for the other callers.
 */
import type { Prisma } from "../../generated/prisma/client.js";
import { scopeWhere, type DataScope } from "../../auth/data-scope.js";

// Data scope → Prisma filter for work orders ("own" without a staff record matches nothing).
// Exported for the parts pages (work orders listed next to a part follow the same scope) and the asset costs.
export const workOrderScopeFilter = (scope: DataScope): Prisma.WorkOrderWhereInput =>
    scopeWhere<Prisma.WorkOrderWhereInput>(scope, {
        byBuildings: (ids) => ({ buildingId: { in: ids } }),
        byOwn: ({ staffId }) => (staffId ? { assignees: { some: { id: staffId } } } : { id: { in: [] } }),
    }) ?? {};
