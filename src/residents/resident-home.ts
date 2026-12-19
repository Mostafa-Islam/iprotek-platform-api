/**
 * File: src/residents/resident-home.ts
 * Purpose: The resident behind a login, with the unit they live in NOW (CORE, Step 44): an ACTIVE resident with an open stay, or null.
 *          One helper for the resident pages of Privileges, Assistant and WhatsApp. A moved-out resident gets null → no access.
 */
import type { Prisma, ResidentType } from "../generated/prisma/client.js";
import type { PrismaService } from "../prisma/prisma.service.js";

export type ResidentHome = {
    residentId: string;
    userId: string | null;
    name: string;
    type: ResidentType;
    companyId: string;
    companyCode: string;
    unitId: string;
    unitNumber: string;
    levelId: string;
    buildingId: string;
    buildingName: string;
};

type Db = PrismaService | Prisma.TransactionClient;

async function find(db: Db, where: Prisma.ResidentStayWhereInput): Promise<ResidentHome[]> {
    const stays = await db.residentStay.findMany({
        where: { movedOutOn: null, ...where },
        orderBy: { movedInOn: "asc" },
        select: {
            residentId: true,
            type: true,
            companyId: true,
            company: { select: { code: true } },
            resident: { select: { name: true, userId: true } },
            unit: { select: { id: true, number: true, levelId: true } },
            building: { select: { id: true, name: true } },
        },
    });
    return stays.map((s) => ({
        residentId: s.residentId!,
        userId: s.resident!.userId,
        name: s.resident!.name,
        type: s.type,
        companyId: s.companyId,
        companyCode: s.company.code,
        unitId: s.unit.id,
        unitNumber: s.unit.number,
        levelId: s.unit.levelId,
        buildingId: s.building.id,
        buildingName: s.building.name,
    }));
}

// By login
export async function homeOfUser(db: Db, companyCode: string, userId: string): Promise<ResidentHome | null> {
    return (await find(db, { company: { code: companyCode }, resident: { is: { userId, status: "ACTIVE" } } }))[0] ?? null;
}

// By resident records (one phone may belong to several: a resident with two units has two records)
export function homesOfResidents(db: Db, companyId: string, residentIds: string[]): Promise<ResidentHome[]> {
    return residentIds.length ? find(db, { companyId, residentId: { in: residentIds }, resident: { is: { status: "ACTIVE" } } }) : Promise.resolve([]);
}
