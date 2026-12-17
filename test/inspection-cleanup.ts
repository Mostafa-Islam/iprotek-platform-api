/**
 * File: test/inspection-cleanup.ts
 * Purpose: e2e clean-up (Step 43): a Unit Owner / Master Tenant moving in or out gets a move-in / move-out form, and a form blocks
 *          deleting its stay and unit (NoAction). Tests that move people call this BEFORE they delete the stays — only with ids of their
 *          own units / stays. Its lines, photos and signatures cascade; stored files and audit rows go too.
 */
import type { StorageService } from "../src/common/storage/storage.service.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import type { PrismaService } from "../src/prisma/prisma.service.js";

export async function removeInspections(prisma: PrismaService, of: { unitIds?: string[]; stayIds?: string[] }, storage?: StorageService) {
    const where: Prisma.InspectionWhereInput = { OR: [{ unitId: { in: of.unitIds ?? [] } }, { stayId: { in: of.stayIds ?? [] } }] };
    const forms = await prisma.inspection.findMany({ where, select: { id: true, pdfStored: true, photos: { select: { storedName: true } }, signatures: { select: { storedName: true } } } });
    const ids = forms.map((f) => f.id);
    await prisma.auditLog.deleteMany({ where: { entityType: "inspection", entityId: { in: ids } } });
    await prisma.inspection.deleteMany({ where: { id: { in: ids } } });
    await storage?.removeQuietly(forms.flatMap((f) => [...(f.pdfStored ? [f.pdfStored] : []), ...f.photos.map((p) => p.storedName), ...f.signatures.map((s) => s.storedName)]));
}
