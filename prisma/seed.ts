/**
 * File: prisma/seed.ts
 * Purpose: Fills the database with starting data for development:
 *          the IMS company, its buildings, levels and units.
 *          Safe to run again: it deletes IMS first, then recreates it.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";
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
    // Remove old IMS data (cascade deletes buildings, levels, units)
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

    console.log(`Seeded ${company.name}: ${BUILDINGS.length} buildings, ${unitCount} units`);
}

// Run, then always close the connection
main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(() => prisma.$disconnect());