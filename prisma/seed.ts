/**
 * File: prisma/seed.ts
 * Purpose: Fills the database with starting data for development:
 *          the IMS company, its buildings, levels and units, and residents.
 *          Safe to run again: it deletes IMS first, then recreates it.
 *          At the end unit.occupied is recomputed from the residents (≥1 ACTIVE resident).
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma, type RecordStatus, type ResidentType } from "../src/generated/prisma/client.js";
import { hash } from "bcryptjs";
// Same connection setup as PrismaService
const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

// Shape of one building in the seed list
type BuildingSeed = {
    code: string;
    name: string;
    nameAr: string;
    type: string;
    zone: string;
    street: string;
    buildingNo: string;
    basements: number;
    floors: number;
    unitsPerFloor: number;
    hasRoof: boolean;
};

// Buildings to create (same style as the front-end mock)
const BUILDINGS: BuildingSeed[] = [
    { code: "BLD-001", name: "Pearl Tower", nameAr: "برج اللؤلؤة", type: "residential", zone: "66", street: "Porto Arabia", buildingNo: "12", basements: 2, floors: 12, unitsPerFloor: 6, hasRoof: true },
    { code: "BLD-002", name: "West Bay Plaza", nameAr: "بلازا الخليج الغربي", type: "commercial", zone: "61", street: "Al Corniche", buildingNo: "45", basements: 3, floors: 20, unitsPerFloor: 4, hasRoof: true },
    { code: "BLD-003", name: "Lusail Residence", nameAr: "سكن لوسيل", type: "residential", zone: "69", street: "Marina Blvd", buildingNo: "7", basements: 1, floors: 8, unitsPerFloor: 8, hasRoof: false },
    { code: "BLD-004", name: "Msheireb Heights", nameAr: "مرتفعات مشيرب", type: "mixed", zone: "3", street: "Msheireb St", buildingNo: "21", basements: 2, floors: 10, unitsPerFloor: 5, hasRoof: true },
];

// Two-digit numbers: 3 → "03"
const pad2 = (n: number) => String(n).padStart(2, "0");

// Builds the level list for one building, from bottom to top
function buildLevels(b: BuildingSeed) {
    const levels: { code: string; name: string; sortOrder: number }[] = [];

    // Basements: B2, B1 (negative order so they sort under ground)
    for (let i = b.basements; i >= 1; i--) {
        levels.push({ code: `B${i}`, name: `Basement ${i}`, sortOrder: -i });
    }

    // Ground floor
    levels.push({ code: "G", name: "Ground Floor", sortOrder: 0 });

    // Normal floors: 01, 02, 03...
    for (let i = 1; i <= b.floors; i++) {
        levels.push({ code: pad2(i), name: `Floor ${i}`, sortOrder: i });
    }

    // Roof
    if (b.hasRoof) {
        levels.push({ code: "R", name: "Roof", sortOrder: b.floors + 1 });
    }

    return levels;
}

async function main() {
    // Remove old IMS data. Residents first (their unit link is NoAction),
    // then the company (cascade deletes buildings, levels, units, roles, users)
    await prisma.resident.deleteMany({ where: { company: { code: "TNT-0001" } } });
    await prisma.company.deleteMany({ where: { code: "TNT-0001" } });

    // The first company on the platform
    const company = await prisma.company.create({
        data: { code: "TNT-0001", name: "IMS Facilities & Projects Management" },
    });
    // First login account for IMS (change the password after the first login)
    // System role with every permission (locked = can't be edited or deleted)
    const fullAccess = await prisma.role.create({
        data: {
            companyId: company.id,
            name: "Full Access Administrator",
            description: "Full system access with all administrative privileges",
            locked: true,
            scope: "all",
            permissions: ["*"],
        },
    });

    // First login account for IMS (change the password after the first login)
    await prisma.user.create({
        data: {
            companyId: company.id,
            roleId: fullAccess.id,
            email: "admin@ims.qa",
            name: "IMS Admin",
            jobTitle: "Company Administrator",
            passwordHash: await hash("Admin@123", 10),
        },
    });
    let unitCount = 0;

    for (const b of BUILDINGS) {
        // Create the building (without the layout fields)
        const building = await prisma.building.create({
            data: {
                companyId: company.id,
                code: b.code,
                name: b.name,
                nameAr: b.nameAr,
                type: b.type,
                city: "Doha",
                zone: b.zone,
                street: b.street,
                buildingNo: b.buildingNo,
            },
        });

        for (const lv of buildLevels(b)) {
            const level = await prisma.level.create({
                data: { companyId: company.id, buildingId: building.id, ...lv },
            });

            // Decide which units go on this level
            let units: { number: string; category: "UNIT" | "AREA"; type: string }[] = [];

            if (lv.code.startsWith("B")) {
                // Basements: 10 parking spaces each
                units = Array.from({ length: 10 }, (_, i) => ({
                    number: `P-${lv.code}${pad2(i + 1)}`,
                    category: "UNIT",
                    type: "parking",
                }));
            } else if (lv.code === "G") {
                // Ground: common areas
                units = [
                    { number: "A-G01", category: "AREA", type: "lobby" },
                    { number: "A-G02", category: "AREA", type: "gym" },
                    { number: "A-G03", category: "AREA", type: "plant-room" },
                ];
            } else if (lv.code !== "R") {
                // Normal floors: apartments or offices
                const unitType = b.type === "commercial" ? "office" : "apartment";
                units = Array.from({ length: b.unitsPerFloor }, (_, i) => ({
                    number: `U-${lv.code}${pad2(i + 1)}`,
                    category: "UNIT",
                    type: unitType,
                }));
            }

            if (units.length === 0) continue;

            // Insert all units of the level in one query.
            // About 70% of rentable units are occupied (fixed pattern, same on every run).
            await prisma.unit.createMany({
                data: units.map((u, i) => ({
                    companyId: company.id,
                    buildingId: building.id,
                    levelId: level.id,
                    ...u,
                    occupied: u.category === "UNIT" && u.type !== "parking" && (i + lv.sortOrder) % 10 < 7,
                })),
            });

            unitCount += units.length;
        }
    }

    const residentCount = await seedResidents(company.id);
    const occupiedCount = await refreshAllOccupancy(company.id);

    console.log(
        `Seeded ${company.name}: ${BUILDINGS.length} buildings, ${unitCount} units, ` +
            `${residentCount} residents, ${occupiedCount} occupied units`,
    );
}

// ---------- Residents ----------

// Names used to build residents (mix of local and expat names)
const FIRST = ["Abdullah", "Maryam", "Omar", "Noora", "Hamad", "Aisha", "Yousef", "Sara", "Ali", "Latifa", "John", "Priya", "Ahmed", "Hessa", "David", "Reem"];
const LAST = ["Al-Marri", "Al-Sulaiti", "Al-Kuwari", "Al-Mohannadi", "Al-Naimi", "Haddad", "Smith", "Nair", "Al-Hajri", "Khan"];

// Day n after 2025-01-01 as a date (for move-in and lease dates)
const dayAfter = (n: number) => new Date(Date.UTC(2025, 0, 1 + n));

// Builds one resident (fixed patterns → same data on every run)
function makeResident(n: number, unit: { id: string; buildingId: string }, type: ResidentType, status: RecordStatus, companyId: string) {
    const first = FIRST[n % FIRST.length];
    const last = LAST[(n * 7) % LAST.length];
    const isTenant = type === "master_tenant" || type === "tenant_member";
    const start = (n * 37) % 600; // lease / move-in somewhere in 2025–2026

    return {
        companyId,
        buildingId: unit.buildingId,
        unitId: unit.id,
        type,
        status,
        name: `${first} ${last}`,
        // number in the email keeps it unique per company
        email: `${first}.${last}${n}`.toLowerCase().replace(/[^a-z0-9.]/g, "") + "@mail.qa",
        // Qatar mobile: +974 then 8 digits starting with 3, 5, 6 or 7
        phone: `+974 ${[3, 5, 6, 7][n % 4]}${String(1_000_000 + ((n * 7919) % 8_999_999)).padStart(7, "0")}`,
        // About a third have a QID (11 digits, starts with 2 or 3)
        idType: n % 3 === 0 ? "QID" : null,
        idNumber: n % 3 === 0 ? `${2 + (n % 2)}${String(8_400_000_000 + n * 104_729).slice(-10)}` : null,
        tags: n % 9 === 0 ? ["VIP"] : [],
        appMember: n % 4 !== 3, // most residents use the app
        moveInDate: dayAfter(start),
        leaseStart: isTenant ? dayAfter(start) : null,
        leaseEnd: isTenant ? dayAfter(start + 365) : null,
    } satisfies Prisma.ResidentCreateManyInput;
}

// Residents for about half of the occupied apartments / offices, following the API rules:
// one primary (Owner or Master Tenant) per unit; members only under a current primary.
async function seedResidents(companyId: string) {
    const occupied = await prisma.unit.findMany({
        where: { companyId, category: "UNIT", occupied: true },
        orderBy: [{ building: { code: "asc" } }, { number: "asc" }],
        select: { id: true, buildingId: true },
    });

    const rows: Prisma.ResidentCreateManyInput[] = [];
    let n = 0; // running person number (names, phones, emails)

    // Every other occupied unit gets residents
    occupied.forEach((unit, i) => {
        if (i % 2 !== 0) return;
        const k = i / 2; // unit counter

        // Primary: owners and master tenants alternate; some pending (invited) or inactive (moved out)
        const primary: ResidentType = k % 2 === 0 ? "owner" : "master_tenant";
        const status: RecordStatus = k % 15 === 14 ? "INACTIVE" : k % 10 === 9 ? "PENDING" : "ACTIVE";
        rows.push(makeResident(n++, unit, primary, status, companyId));

        // Members only when the primary is current (ACTIVE / PENDING): 1 on every 3rd unit, 2 on every 6th
        if (status === "INACTIVE") return;
        const memberType: ResidentType = primary === "owner" ? "member" : "tenant_member";
        const members = k % 6 === 0 ? 2 : k % 3 === 0 ? 1 : 0;
        for (let m = 0; m < members; m++) {
            rows.push(makeResident(n++, unit, memberType, k % 5 === 0 && m === 1 ? "INACTIVE" : "ACTIVE", companyId));
        }
    });

    await prisma.resident.createMany({ data: rows });
    return rows.length;
}

// Makes unit.occupied match the residents: occupied = at least one ACTIVE resident
async function refreshAllOccupancy(companyId: string) {
    await prisma.unit.updateMany({ where: { companyId }, data: { occupied: false } });
    const result = await prisma.unit.updateMany({
        where: { companyId, residents: { some: { status: "ACTIVE" } } },
        data: { occupied: true },
    });
    return result.count;
}

// Run, then always close the connection
main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(() => prisma.$disconnect());