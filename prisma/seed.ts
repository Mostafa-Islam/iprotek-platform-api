/**
 * File: prisma/seed.ts
 * Purpose: Fills the database with starting data for development:
 *          the IMS company, its 4 default roles (src/roles/default-roles.ts), buildings, levels
 *          and units, residents, staff, categories (asset, part, work order, PM) and assets.
 *          Stops at once if a default role uses a permission missing from src/auth/permission-list.ts.
 *          Safe to run again: it deletes IMS first, then recreates it.
 *          At the end unit.occupied is recomputed from the residents (≥1 ACTIVE resident).
 *          Warranty dates are relative to TODAY, so "expired" / "expiring soon" stay true on every run.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import {
    PrismaClient,
    type AssetCriticality,
    type AssetStatus,
    type CategoryType,
    type Prisma,
    type RecordStatus,
    type ResidentType,
} from "../src/generated/prisma/client.js";
import { hash } from "bcryptjs";
import { createDefaultRoles, unknownDefaultPermissions } from "../src/roles/default-roles.js";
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
    // Safety check: the permission list lives in two places (front + API) — CLAUDE.md §6.8
    const unknown = unknownDefaultPermissions();
    if (unknown.length > 0) {
        throw new Error(`Default roles use permissions missing from src/auth/permission-list.ts: ${unknown.join(", ")}`);
    }

    // Remove old IMS data. Assets and residents first (their location links are NoAction),
    // then the company (cascade deletes buildings, levels, units, roles, users, staff, categories)
    await prisma.asset.deleteMany({ where: { company: { code: "TNT-0001" } } });
    await prisma.resident.deleteMany({ where: { company: { code: "TNT-0001" } } });
    await prisma.company.deleteMany({ where: { code: "TNT-0001" } });

    // The first company on the platform
    const company = await prisma.company.create({
        data: { code: "TNT-0001", name: "IMS Facilities & Projects Management" },
    });
    // The 4 default roles (same function the Super Admin "create company" will use);
    // returns the locked Full Access role
    const fullAccess = await createDefaultRoles(prisma, company.id);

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
    const staffCount = await seedStaff(company.id);
    const assetCount = await seedAssets(company.id);

    console.log(
        `Seeded ${company.name}: ${BUILDINGS.length} buildings, ${unitCount} units, ` +
            `${residentCount} residents, ${occupiedCount} occupied units, ` +
            `${staffCount} staff, ${CATEGORIES.length + OTHER_CATEGORIES.length} categories, ${assetCount} assets`,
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

// ---------- Staff (core) ----------

// Staff members: skills + the buildings they work in (index into BUILDINGS)
const STAFF: { name: string; jobTitle: string; department: string; skills: string[]; buildings: number[]; qid?: boolean; inactive?: boolean }[] = [
    { name: "Rajesh Kumar", jobTitle: "HVAC Technician", department: "Maintenance", skills: ["HVAC", "Electrical"], buildings: [0, 1], qid: true },
    { name: "Mohammed Rafiq", jobTitle: "Electrician", department: "Maintenance", skills: ["Electrical", "General"], buildings: [0, 2] },
    { name: "Suresh Pillai", jobTitle: "Plumber", department: "Maintenance", skills: ["Plumbing"], buildings: [1, 3], qid: true },
    { name: "Ahmed Saeed", jobTitle: "Maintenance Supervisor", department: "Maintenance", skills: ["General", "HVAC", "Plumbing"], buildings: [0, 1, 2, 3] },
    { name: "Joseph Mathew", jobTitle: "Fire Safety Officer", department: "Security", skills: ["Fire Safety"], buildings: [0, 1, 2] },
    { name: "Khalid Hassan", jobTitle: "Lift Technician", department: "Maintenance", skills: ["Elevator", "Electrical"], buildings: [1, 3], qid: true },
    { name: "Ramon Santos", jobTitle: "Carpenter", department: "Maintenance", skills: ["Carpentry", "Painting"], buildings: [2, 3] },
    { name: "Bikash Thapa", jobTitle: "Cleaner", department: "Cleaning", skills: ["Cleaning"], buildings: [0] },
    { name: "Grace Mensah", jobTitle: "Cleaning Supervisor", department: "Cleaning", skills: ["Cleaning", "General"], buildings: [0, 1, 2, 3], qid: true },
    { name: "Imran Ali", jobTitle: "Security Guard", department: "Security", skills: ["Fire Safety", "General"], buildings: [3], inactive: true },
];

async function seedStaff(companyId: string) {
    const buildings = await prisma.building.findMany({ where: { companyId }, orderBy: { code: "asc" }, select: { id: true } });

    // One by one: the building links (many-to-many) need nested "connect"
    for (const [i, s] of STAFF.entries()) {
        await prisma.staff.create({
            data: {
                companyId,
                employeeId: `EMP-${String(i + 1).padStart(4, "0")}`,
                name: s.name,
                jobTitle: s.jobTitle,
                department: s.department,
                phone: `+974 ${[3, 5, 6, 7][i % 4]}${String(2_100_000 + i * 104_729).slice(-7)}`,
                email: s.name.toLowerCase().replace(" ", ".") + "@ims.qa",
                idType: s.qid ? "QID" : null,
                idNumber: s.qid ? `2${String(8_560_000_000 + i * 7_919).slice(-10)}` : null,
                skills: s.skills,
                status: s.inactive ? "INACTIVE" : "ACTIVE",
                buildings: { connect: s.buildings.map((b) => ({ id: buildings[b].id })) },
            },
        });
    }
    return STAFF.length;
}

// ---------- Categories (4 types) + assets (Maintenance module) ----------

// Asset categories (type ASSET), with codes used by the asset list below
const CATEGORIES = [
    { code: "HVAC", name: "HVAC", color: "teal", description: "Air conditioning, chillers, ventilation" },
    { code: "ELEC", name: "Electrical", color: "warning", description: "Distribution boards, lighting, cabling" },
    { code: "PLMB", name: "Plumbing", color: "primary", description: "Pipes, valves, water heaters" },
    { code: "FIRE", name: "Fire Safety", color: "danger", description: "Fire alarm panels, sprinklers, extinguishers" },
    { code: "ELEV", name: "Elevator", color: "indigo", description: "Passenger and service lifts" },
    { code: "GEN", name: "Generator", color: "purple", description: "Standby diesel generators" },
    { code: "CCTV", name: "CCTV & Access", color: "indigo", description: "Cameras, recorders, access control" },
    { code: "PUMP", name: "Pumps", color: "primary", description: "Booster, transfer and sump pumps" },
    { code: "FURN", name: "Furniture & Fixtures", color: "success", description: "Furniture, gym equipment, fixtures" },
    { code: "IT", name: "IT & Network", color: "teal", description: "Switches, Wi-Fi, servers" },
];

// One asset per building: where it goes (level code + optional unit number) and its details
type AssetSeed = {
    name: string;
    category: string;
    level: string;
    unit?: string;
    brand: string;
    model: string;
    cost: number;
    criticality: AssetCriticality;
    only?: number[]; // only in these buildings (index into BUILDINGS)
};

const ASSETS: AssetSeed[] = [
    { name: "Passenger Elevator 1", category: "ELEV", level: "G", brand: "KONE", model: "MonoSpace 500", cost: 285000, criticality: "HIGH" },
    { name: "Passenger Elevator 2", category: "ELEV", level: "G", brand: "Schindler", model: "3300", cost: 260000, criticality: "HIGH" },
    { name: "Standby Generator", category: "GEN", level: "G", unit: "A-G03", brand: "Caterpillar", model: "C15 500 kVA", cost: 410000, criticality: "CRITICAL" },
    { name: "Fire Alarm Control Panel", category: "FIRE", level: "G", unit: "A-G01", brand: "Honeywell", model: "Notifier NFS2-3030", cost: 48000, criticality: "CRITICAL" },
    { name: "Domestic Water Booster Pump", category: "PUMP", level: "G", unit: "A-G03", brand: "Grundfos", model: "Hydro MPC-E", cost: 36500, criticality: "HIGH" },
    { name: "Sump Pump", category: "PUMP", level: "B1", brand: "Wilo", model: "Drain TS 40", cost: 6800, criticality: "MEDIUM" },
    { name: "CCTV Network Video Recorder", category: "CCTV", level: "G", unit: "A-G01", brand: "Hikvision", model: "DS-9664NI-M8", cost: 14200, criticality: "MEDIUM" },
    { name: "Main LV Distribution Board", category: "ELEC", level: "B1", brand: "Schneider", model: "Prisma P", cost: 92000, criticality: "CRITICAL" },
    { name: "Split AC Unit", category: "HVAC", level: "03", unit: "U-0301", brand: "Daikin", model: "FTKF50", cost: 3900, criticality: "LOW" },
    { name: "Rooftop Chiller", category: "HVAC", level: "R", brand: "Carrier", model: "AquaEdge 23XRV", cost: 520000, criticality: "CRITICAL", only: [0, 1, 3] },
    { name: "Chiller", category: "HVAC", level: "G", unit: "A-G03", brand: "Trane", model: "CenTraVac CVHF", cost: 480000, criticality: "CRITICAL", only: [2] },
    { name: "Gym Treadmill", category: "FURN", level: "G", unit: "A-G02", brand: "Technogym", model: "Run 700", cost: 31000, criticality: "LOW", only: [0, 2] },
    { name: "Core Network Switch", category: "IT", level: "G", unit: "A-G01", brand: "Cisco", model: "Catalyst 9300", cost: 18500, criticality: "MEDIUM", only: [1, 3] },
];

// Default categories for the other 3 types (TimeTec-like lists)
const OTHER_CATEGORIES: { type: CategoryType; code: string; name: string; color: string }[] = [
    // Parts (spare parts module later)
    { type: "PART", code: "ACC", name: "Accessories", color: "teal" },
    { type: "PART", code: "COMP", name: "Components", color: "indigo" },
    { type: "PART", code: "CONS", name: "Consumables", color: "warning" },
    { type: "PART", code: "SPARE", name: "Spare Parts", color: "primary" },
    { type: "PART", code: "HW", name: "Hardware", color: "purple" },
    { type: "PART", code: "TOOL", name: "Tools", color: "success" },
    { type: "PART", code: "OTH", name: "Others", color: "primary" },
    // Work orders (Step 21)
    { type: "WORK_ORDER", code: "MAINT", name: "Maintenance", color: "primary" },
    { type: "WORK_ORDER", code: "REP", name: "Repairs", color: "danger" },
    { type: "WORK_ORDER", code: "SERV", name: "Service", color: "teal" },
    { type: "WORK_ORDER", code: "INSP", name: "Inspections", color: "indigo" },
    { type: "WORK_ORDER", code: "INST", name: "Installations", color: "purple" },
    { type: "WORK_ORDER", code: "TRBL", name: "Troubleshooting", color: "warning" },
    { type: "WORK_ORDER", code: "CLEAN", name: "Cleaning", color: "success" },
    { type: "WORK_ORDER", code: "TEST", name: "Testing", color: "teal" },
    { type: "WORK_ORDER", code: "OTH", name: "Others", color: "primary" },
    // Preventive maintenance (PPM later)
    { type: "PM", code: "PINSP", name: "Planned Inspections", color: "indigo" },
    { type: "PM", code: "SCHED", name: "Scheduled Maintenance", color: "primary" },
    { type: "PM", code: "ROUT", name: "Routine Checkups", color: "teal" },
    { type: "PM", code: "PSERV", name: "Preventive Servicing", color: "success" },
    { type: "PM", code: "CALIB", name: "Calibration", color: "purple" },
    { type: "PM", code: "OTH", name: "Others", color: "primary" },
];

const SUPPLIERS = ["Al Jazeera Technical Services", "Qatar Engineering Supplies", "Doha MEP Trading", "Gulf Facility Solutions"];

// Today (UTC, no time) + n days → warranty dates stay relative to the day the seed runs
const fromToday = (n: number) => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + n));
};

async function seedAssets(companyId: string) {
    // Part / work order / PM categories in one insert
    await prisma.category.createMany({ data: OTHER_CATEGORIES.map((c) => ({ companyId, ...c })) });

    // Asset categories by code → id (used by the assets below)
    const categoryId = new Map<string, string>();
    for (const c of CATEGORIES) {
        const created = await prisma.category.create({ data: { companyId, type: "ASSET", ...c } });
        categoryId.set(c.code, created.id);
    }

    const buildings = await prisma.building.findMany({
        where: { companyId },
        orderBy: { code: "asc" },
        select: { id: true, code: true, levels: { select: { id: true, code: true } }, units: { select: { id: true, number: true } } },
    });

    const rows: Prisma.AssetCreateManyInput[] = [];
    buildings.forEach((b, bi) => {
        for (const a of ASSETS) {
            if (a.only && !a.only.includes(bi)) continue;
            const level = b.levels.find((l) => l.code === a.level);
            if (!level) continue; // e.g. no roof
            const unit = a.unit ? b.units.find((u) => u.number === a.unit) : undefined;

            // i = asset counter → fixed patterns for warranty and status
            const i = rows.length;
            const warranty = i % 9 === 0 ? -(15 + i) : i % 9 === 4 ? 5 + (i % 20) : 200 + ((i * 53) % 700);
            const status: AssetStatus = i === 25 ? "DISPOSED" : i === 15 || i === 33 ? "OUT_OF_SERVICE" : i % 10 === 7 ? "UNDER_MAINTENANCE" : "ACTIVE";
            const purchase = new Date(Date.UTC(2021 + (i % 4), i % 12, 1 + (i % 27)));

            rows.push({
                companyId,
                assetCode: `AST-${String(i + 1).padStart(5, "0")}`,
                name: a.name,
                categoryId: categoryId.get(a.category)!,
                buildingId: b.id,
                levelId: level.id,
                unitId: unit?.id ?? null,
                brand: a.brand,
                model: a.model,
                serialNumber: `${a.category}-${b.code.slice(-3)}-${String(1000 + i * 37)}`,
                supplier: SUPPLIERS[i % SUPPLIERS.length],
                purchaseDate: purchase,
                purchaseCost: a.cost,
                installDate: new Date(purchase.getTime() + 30 * 86_400_000),
                warrantyExpiry: fromToday(warranty),
                status,
                criticality: a.criticality,
                notes: status === "OUT_OF_SERVICE" ? "Waiting for spare parts from the supplier" : null,
            });
        }
    });

    await prisma.asset.createMany({ data: rows });
    return rows.length;
}

// Run, then always close the connection
main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(() => prisma.$disconnect());