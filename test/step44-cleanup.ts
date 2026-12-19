/**
 * File: test/step44-cleanup.ts
 * Purpose: e2e clean-up (Step 44), only with ids of the test's own records:
 *          - removeCards(): a resident moving into Pearl Tower gets an automatic privilege card; it would stay behind as a card without a
 *            resident. Call it BEFORE the residents are deleted
 *          - removeNotices(): decisions about requests / bookings notify the resident; those of the seeded resident login would stay in their bell
 */
import type { PrismaService } from "../src/prisma/prisma.service.js";

export async function removeCards(prisma: PrismaService, residentIds: string[]) {
    const ids = (await prisma.privilegeCard.findMany({ where: { residentId: { in: residentIds } }, select: { id: true } })).map((c) => c.id);
    await prisma.auditLog.deleteMany({ where: { entityType: "privilege-card", entityId: { in: ids } } });
    await prisma.offerRedemption.deleteMany({ where: { cardId: { in: ids } } });
    await prisma.privilegeCard.deleteMany({ where: { id: { in: ids } } });
}

// relatedIds = work requests, bookings… (deliveries cascade)
export async function removeNotices(prisma: PrismaService, relatedIds: string[]) {
    await prisma.notification.deleteMany({ where: { relatedId: { in: relatedIds.filter(Boolean) } } });
}
