/**
 * File: prisma/seed.ts
 * Purpose: Fills the database with starting data for development:
 *          the IMS company, its 4 default roles (src/roles/default-roles.ts), buildings, levels
 *          and units, residents, staff (2 technicians with a portal login), categories (asset, part,
 *          work order, PM), assets, ~25 work orders with their activity timeline, one resident with a
 *          portal login (Requester role) and 11 work requests in every status (2 converted to work orders).
 *          Stops at once if a default role uses a permission missing from src/auth/permission-list.ts.
 *          Safe to run again: it deletes IMS first, then recreates it.
 *          At the end unit.occupied is recomputed from the residents (≥1 ACTIVE resident).
 *          Warranty and due dates are relative to TODAY, so "expired" / "overdue" stay true on every run.
 *          Assets with a work order IN_PROGRESS / ON_HOLD end up UNDER_MAINTENANCE (same rule as the API).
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
    type WorkOrderPriority,
    type WorkOrderStatus,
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

    // Remove old IMS data. Work requests, work orders, assets and residents first (their links are NoAction),
    // then the company (cascade deletes buildings, levels, units, roles, users, staff, categories)
    await prisma.workRequest.deleteMany({ where: { company: { code: "TNT-0001" } } });
    await prisma.workOrder.deleteMany({ where: { company: { code: "TNT-0001" } } });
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
    const logins = await seedTechnicianLogins(company.id);
    const workOrderCount = await seedWorkOrders(company.id);
    const resident = await seedResidentLogin(company.id);
    const requestCount = await seedWorkRequests(company.id, resident);

    console.log(
        `Seeded ${company.name}: ${BUILDINGS.length} buildings, ${unitCount} units, ` +
            `${residentCount} residents, ${occupiedCount} occupied units, ` +
            `${staffCount} staff (${logins} with portal login), ${CATEGORIES.length + OTHER_CATEGORIES.length} categories, ` +
            `${assetCount} assets, ${workOrderCount + 2} work orders, ${requestCount} work requests`,
    );
    console.log(`Logins: admin@ims.qa / Admin@123 · rajesh.kumar@ims.qa / Tech@1234 · ${resident.email} / Resident@123 (resident, Requester)`);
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
            // UNDER_MAINTENANCE is never set here: the work orders below set it (like the API)
            const status: AssetStatus = i === 25 ? "DISPOSED" : i === 15 || i === 33 ? "OUT_OF_SERVICE" : "ACTIVE";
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

// ---------- Staff portal logins (core) ----------

// EMP-0001 Rajesh Kumar and EMP-0002 Mohammed Rafiq log in as technicians (password Tech@1234)
async function seedTechnicianLogins(companyId: string) {
    const technician = await prisma.role.findFirstOrThrow({ where: { companyId, name: "Technician" }, select: { id: true } });
    const staff = await prisma.staff.findMany({
        where: { companyId, employeeId: { in: ["EMP-0001", "EMP-0002"] } },
        select: { id: true, name: true, email: true, phone: true, jobTitle: true, buildings: { select: { id: true } } },
    });
    const passwordHash = await hash("Tech@1234", 10);

    for (const s of staff) {
        const user = await prisma.user.create({
            data: {
                companyId,
                roleId: technician.id,
                email: s.email!,
                name: s.name,
                jobTitle: s.jobTitle,
                phone: s.phone,
                passwordHash,
                status: "ACTIVE",
                buildings: { connect: s.buildings }, // same buildings as the staff record
            },
        });
        await prisma.staff.update({ where: { id: s.id }, data: { userId: user.id } });
    }
    return staff.length;
}

// ---------- Work orders (Maintenance module) ----------

// One seeded work order. "where": an asset name (its place is used), a unit number, or a level code.
type WorkOrderSeed = {
    title: string;
    category: string; // WORK_ORDER category code
    status: WorkOrderStatus;
    priority: WorkOrderPriority;
    building: number; // index into BUILDINGS
    asset?: string;
    unit?: string;
    level?: string;
    due?: number; // days from today (negative = past)
    assign: number[]; // index into STAFF
    requester?: "resident" | string; // a resident of the building, or a typed name
};

const WORK_ORDERS: WorkOrderSeed[] = [
    { title: "AC not cooling in U-0301", category: "REP", status: "IN_PROGRESS", priority: "HIGH", building: 0, asset: "Split AC Unit", due: 2, assign: [0], requester: "resident" },
    { title: "Chiller high-pressure alarm", category: "TRBL", status: "IN_PROGRESS", priority: "URGENT", building: 1, asset: "Rooftop Chiller", due: -1, assign: [0, 3], requester: "Building manager" },
    { title: "Quarterly generator load test", category: "TEST", status: "OPEN", priority: "MEDIUM", building: 0, asset: "Standby Generator", due: 7, assign: [1] },
    { title: "Fire alarm panel fault light", category: "INSP", status: "ON_HOLD", priority: "HIGH", building: 0, asset: "Fire Alarm Control Panel", due: -3, assign: [4], requester: "Security desk" },
    { title: "Elevator 2 door sensor", category: "REP", status: "IN_PROGRESS", priority: "HIGH", building: 1, asset: "Passenger Elevator 2", due: 1, assign: [5], requester: "resident" },
    { title: "Booster pump making noise", category: "MAINT", status: "OPEN", priority: "MEDIUM", building: 2, asset: "Domestic Water Booster Pump", due: -5, assign: [1] },
    { title: "Lobby lights flickering", category: "REP", status: "COMPLETED", priority: "LOW", building: 0, unit: "A-G01", due: -2, assign: [1], requester: "Front desk" },
    { title: "Replace AC filters — Floor 3", category: "SERV", status: "CLOSED", priority: "LOW", building: 0, asset: "Split AC Unit", due: -10, assign: [0] },
    { title: "Water leak under kitchen sink", category: "REP", status: "OPEN", priority: "HIGH", building: 2, unit: "U-0502", due: 1, assign: [], requester: "resident" },
    { title: "CCTV camera offline in the lobby", category: "TRBL", status: "OPEN", priority: "MEDIUM", building: 3, asset: "CCTV Network Video Recorder", due: 3, assign: [3], requester: "Security desk" },
    { title: "Sump pump float switch", category: "REP", status: "CANCELLED", priority: "LOW", building: 0, asset: "Sump Pump", assign: [0] },
    { title: "Network switch port failures", category: "TRBL", status: "IN_PROGRESS", priority: "MEDIUM", building: 1, asset: "Core Network Switch", due: 4, assign: [0], requester: "IT team" },
    { title: "Main LV board thermal scan", category: "INSP", status: "COMPLETED", priority: "MEDIUM", building: 1, asset: "Main LV Distribution Board", due: -4, assign: [0, 3] },
    { title: "Gym treadmill belt slipping", category: "REP", status: "OPEN", priority: "LOW", building: 2, asset: "Gym Treadmill", due: 10, assign: [6], requester: "resident" },
    { title: "Repaint corridor walls — Floor 5", category: "MAINT", status: "OPEN", priority: "LOW", building: 3, level: "05", due: 14, assign: [6] },
    { title: "Deep cleaning after renovation", category: "CLEAN", status: "COMPLETED", priority: "MEDIUM", building: 0, unit: "U-0401", due: -1, assign: [7, 8], requester: "resident" },
    { title: "Install new door lock", category: "INST", status: "OPEN", priority: "MEDIUM", building: 3, unit: "U-0702", due: -2, assign: [6], requester: "resident" },
    { title: "Chiller annual service", category: "SERV", status: "ON_HOLD", priority: "MEDIUM", building: 2, asset: "Chiller", due: 5, assign: [3] },
    { title: "Elevator emergency phone test", category: "TEST", status: "CLOSED", priority: "MEDIUM", building: 3, asset: "Passenger Elevator 2", due: -8, assign: [5] },
    { title: "Fire panel battery replacement", category: "MAINT", status: "COMPLETED", priority: "HIGH", building: 1, asset: "Fire Alarm Control Panel", due: -6, assign: [4, 0] },
    { title: "Blocked drain in parking B1", category: "REP", status: "IN_PROGRESS", priority: "MEDIUM", building: 3, level: "B1", due: 0, assign: [2], requester: "Parking attendant" },
    { title: "Booster pump pressure check", category: "INSP", status: "OPEN", priority: "LOW", building: 1, asset: "Domestic Water Booster Pump", due: 6, assign: [2] },
    { title: "Office AC thermostat reset", category: "REP", status: "CANCELLED", priority: "LOW", building: 1, asset: "Split AC Unit", assign: [0], requester: "resident" },
    { title: "Rooftop chiller vibration", category: "TRBL", status: "IN_PROGRESS", priority: "HIGH", building: 0, asset: "Rooftop Chiller", due: -2, assign: [0] },
    { title: "Generator fuel top-up", category: "SERV", status: "CLOSED", priority: "MEDIUM", building: 2, asset: "Standby Generator", due: -12, assign: [1] },
];

async function seedWorkOrders(companyId: string) {
    const HOUR = 3_600_000;
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const categories = await prisma.category.findMany({ where: { companyId, type: "WORK_ORDER" }, select: { id: true, code: true } });
    const staff = await prisma.staff.findMany({ where: { companyId }, orderBy: { employeeId: "asc" }, select: { id: true, name: true, user: { select: { id: true, name: true } } } });
    const buildings = await prisma.building.findMany({
        where: { companyId },
        orderBy: { code: "asc" },
        select: {
            id: true,
            levels: { select: { id: true, code: true } },
            units: { select: { id: true, number: true, levelId: true } },
            assets: { select: { id: true, name: true, assetCode: true, levelId: true, unitId: true, status: true } },
            residents: { where: { status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true } },
        },
    });
    const busyAssets = new Set<string>();

    for (const [i, w] of WORK_ORDERS.entries()) {
        const b = buildings[w.building];

        // Place: from the asset, the unit or the level
        const asset = w.asset ? b.assets.find((a) => a.name === w.asset) : undefined;
        const unit = w.unit ? b.units.find((u) => u.number === w.unit) : undefined;
        const levelId = asset?.levelId ?? unit?.levelId ?? (w.level ? b.levels.find((l) => l.code === w.level)?.id : undefined) ?? null;
        const unitId = asset?.unitId ?? unit?.id ?? null;

        const assignees = w.assign.map((n) => staff[n]);
        // Status changes are done by the first assignee if they can log in, otherwise by the admin
        const worker = assignees[0]?.user ?? admin;
        const created = new Date(fromToday(-(30 - i)).getTime() + 8 * HOUR);
        const started = new Date(created.getTime() + 24 * HOUR);
        const completed = new Date(fromToday(-(i % 5)).getTime() + 10 * HOUR); // recent → "completed this month"
        const isStarted = w.status !== "OPEN" && w.status !== "CANCELLED";
        const isDone = w.status === "COMPLETED" || w.status === "CLOSED";
        const hours = 1.5 + (i % 4);

        // Timeline rows, oldest first
        const activity: Prisma.WorkOrderActivityCreateWithoutWorkOrderInput[] = [];
        const add = (type: Prisma.WorkOrderActivityCreateWithoutWorkOrderInput["type"], message: string, at: Date, by: { id: string; name: string } | null) =>
            activity.push({ type, message, createdAt: at, actorName: by?.name ?? "System", ...(by ? { user: { connect: { id: by.id } } } : {}) });

        add("CREATED", `Created WO-${String(i + 1).padStart(6, "0")}`, created, admin);
        if (assignees.length) add("ASSIGNED", `Assigned to ${assignees.map((s) => s.name).join(", ")}`, new Date(created.getTime() + HOUR), admin);
        if (w.status === "CANCELLED") add("STATUS_CHANGED", "Open → Cancelled: Not needed any more", new Date(created.getTime() + 3 * HOUR), admin);
        if (isStarted) {
            add("STATUS_CHANGED", "Open → In Progress", started, worker);
            if (asset && asset.status === "ACTIVE") add("UPDATED", `Asset ${asset.assetCode} set to Under Maintenance`, started, null);
        }
        if (w.status === "ON_HOLD") add("STATUS_CHANGED", "In Progress → On Hold: Waiting for spare parts", new Date(started.getTime() + 4 * HOUR), worker);
        if (i % 4 === 0) add("COMMENT", "Please keep the resident updated when the work is done.", new Date(created.getTime() + 2 * HOUR), admin);
        if (isDone) {
            add("STATUS_CHANGED", "In Progress → Completed: Work done and tested", completed, worker);
            if (asset && asset.status === "ACTIVE") add("UPDATED", `Asset ${asset.assetCode} back to Active`, completed, null);
        }
        if (w.status === "CLOSED") add("STATUS_CHANGED", "Completed → Closed", new Date(completed.getTime() + HOUR), admin);

        // A resident of the building, or a typed name
        const resident = w.requester === "resident" ? b.residents[i % Math.max(b.residents.length, 1)] : undefined;

        await prisma.workOrder.create({
            data: {
                companyId,
                woNumber: `WO-${String(i + 1).padStart(6, "0")}`,
                title: w.title,
                description: `${w.title}. Reported on ${created.toISOString().slice(0, 10)}.`,
                categoryId: categories.find((c) => c.code === w.category)?.id ?? null,
                priority: w.priority,
                status: w.status,
                buildingId: b.id,
                levelId,
                unitId,
                assetId: asset?.id ?? null,
                dueDate: w.due === undefined ? null : fromToday(w.due),
                requesterResidentId: resident?.id ?? null,
                requesterName: w.requester && w.requester !== "resident" ? w.requester : null,
                createdById: admin.id,
                createdAt: created,
                startedAt: isStarted ? started : null,
                completedAt: isDone ? completed : null,
                completionNotes: isDone ? "Work done and tested" : null,
                laborHours: isDone ? hours : null,
                laborCost: isDone ? hours * 75 : null,
                closedAt: w.status === "CLOSED" ? new Date(completed.getTime() + HOUR) : null,
                closedById: w.status === "CLOSED" ? admin.id : null,
                assignees: { connect: assignees.map((s) => ({ id: s.id })) },
                activity: { create: activity },
            },
        });

        // Work is happening on the asset → Under Maintenance (same rule as AssetsService.refreshStatus)
        if (asset && (w.status === "IN_PROGRESS" || w.status === "ON_HOLD")) busyAssets.add(asset.id);
    }

    await prisma.asset.updateMany({ where: { id: { in: [...busyAssets] }, status: "ACTIVE" }, data: { status: "UNDER_MAINTENANCE" } });
    return WORK_ORDERS.length;
}

// ---------- Resident portal login (Requester role) ----------

// The first ACTIVE Unit Owner with an email in Pearl Tower gets a login (password Resident@123)
async function seedResidentLogin(companyId: string) {
    const role = await prisma.role.findFirstOrThrow({ where: { companyId, name: "Requester" }, select: { id: true } });
    const resident = await prisma.resident.findFirstOrThrow({
        where: { companyId, type: "owner", status: "ACTIVE", email: { not: null }, building: { code: "BLD-001" } },
        orderBy: { name: "asc" },
        select: { id: true, name: true, email: true, phone: true, buildingId: true, unitId: true, unit: { select: { levelId: true } } },
    });
    const user = await prisma.user.create({
        data: {
            companyId,
            roleId: role.id,
            email: resident.email!,
            name: resident.name,
            phone: resident.phone,
            passwordHash: await hash("Resident@123", 10),
            status: "ACTIVE",
            buildings: { connect: { id: resident.buildingId } },
        },
    });
    await prisma.resident.update({ where: { id: resident.id }, data: { userId: user.id } });
    return { ...resident, email: resident.email!, userId: user.id, levelId: resident.unit.levelId };
}

// ---------- Work requests (Maintenance module) ----------

type ResidentLogin = Awaited<ReturnType<typeof seedResidentLogin>>;

// by: "resident" = the seeded resident (their unit unless "area"), "rajesh" = staff EMP-0001 (Pearl Tower)
type RequestSeed = {
    title: string;
    by: "resident" | "rajesh";
    status: "SUBMITTED" | "APPROVED" | "REJECTED" | "CONVERTED" | "CANCELLED";
    category: string;
    priority?: WorkOrderPriority;
    area?: string; // a common area of Pearl Tower instead of the resident's unit
    reason?: string; // rejection reason
    workOrderStatus?: WorkOrderStatus; // CONVERTED → status of the new work order
};

const WORK_REQUESTS: RequestSeed[] = [
    { title: "Kitchen tap dripping", by: "resident", status: "SUBMITTED", category: "REP", priority: "MEDIUM" },
    { title: "Gym air conditioning too weak", by: "resident", status: "SUBMITTED", category: "SERV", area: "A-G02" },
    { title: "Loose handrail in the staircase", by: "rajesh", status: "SUBMITTED", category: "REP", priority: "HIGH", area: "A-G01" },
    { title: "Lobby door closes too fast", by: "resident", status: "SUBMITTED", category: "REP", area: "A-G01", priority: "LOW" },
    { title: "Balcony door hard to close", by: "resident", status: "APPROVED", category: "REP", priority: "MEDIUM" },
    { title: "Plant room smells of fuel", by: "rajesh", status: "APPROVED", category: "INSP", priority: "URGENT", area: "A-G03" },
    { title: "Paint my living room", by: "resident", status: "REJECTED", category: "MAINT", reason: "Painting inside a unit is the owner's responsibility under the building rules." },
    { title: "Replace the lobby sofa", by: "rajesh", status: "REJECTED", category: "OTH", area: "A-G01", reason: "Not a maintenance item — sent to the facilities budget instead." },
    { title: "No hot water in the bathroom", by: "resident", status: "CONVERTED", category: "REP", priority: "HIGH", workOrderStatus: "IN_PROGRESS" },
    { title: "Water leaking from the ceiling", by: "resident", status: "CONVERTED", category: "REP", priority: "URGENT", workOrderStatus: "COMPLETED" },
    { title: "Doorbell not working", by: "resident", status: "CANCELLED", category: "REP", priority: "LOW" },
];

async function seedWorkRequests(companyId: string, resident: ResidentLogin) {
    const HOUR = 3_600_000;
    const admin = await prisma.user.findFirstOrThrow({ where: { companyId, email: "admin@ims.qa" }, select: { id: true, name: true } });
    const rajesh = await prisma.staff.findFirstOrThrow({ where: { companyId, employeeId: "EMP-0001" }, select: { id: true, name: true, userId: true } });
    const categories = await prisma.category.findMany({ where: { companyId, type: "WORK_ORDER" }, select: { id: true, code: true } });
    const areas = await prisma.unit.findMany({ where: { buildingId: resident.buildingId, category: "AREA" }, select: { id: true, number: true, levelId: true } });
    let woNumber = await prisma.workOrder.count({ where: { companyId } });

    for (const [i, r] of WORK_REQUESTS.entries()) {
        const area = r.area ? areas.find((a) => a.number === r.area) : undefined;
        const byResident = r.by === "resident";
        const created = new Date(fromToday(-(14 - i)).getTime() + 9 * HOUR);
        const reviewed = new Date(created.getTime() + 5 * HOUR);
        const requestNumber = `WR-${String(i + 1).padStart(6, "0")}`;
        const place = {
            buildingId: resident.buildingId,
            levelId: area?.levelId ?? (byResident ? resident.levelId : null),
            unitId: area?.id ?? (byResident ? resident.unitId : null),
        };
        const categoryId = categories.find((c) => c.code === r.category)?.id ?? null;

        // Converted → a new work order created from the request (same data, linked both ways)
        let workOrderId: string | null = null;
        if (r.status === "CONVERTED") {
            woNumber += 1;
            const done = r.workOrderStatus === "COMPLETED";
            const number = `WO-${String(woNumber).padStart(6, "0")}`;
            const wo = await prisma.workOrder.create({
                data: {
                    companyId,
                    woNumber: number,
                    title: r.title,
                    description: `${r.title}. Reported by ${resident.name} (${requestNumber}).`,
                    categoryId,
                    priority: r.priority ?? null,
                    status: r.workOrderStatus ?? "OPEN",
                    ...place,
                    requesterResidentId: resident.id,
                    createdById: admin.id,
                    createdAt: reviewed,
                    startedAt: new Date(reviewed.getTime() + 20 * HOUR),
                    completedAt: done ? new Date(reviewed.getTime() + 30 * HOUR) : null,
                    completionNotes: done ? "Pipe joint replaced and ceiling dried" : null,
                    assignees: { connect: { id: rajesh.id } },
                    activity: {
                        create: [
                            { type: "CREATED", message: `Created ${number}`, actorName: admin.name, user: { connect: { id: admin.id } }, createdAt: reviewed },
                            { type: "UPDATED", message: `Created from request ${requestNumber} (by ${resident.name})`, actorName: admin.name, user: { connect: { id: admin.id } }, createdAt: reviewed },
                            { type: "ASSIGNED", message: `Assigned to ${rajesh.name}`, actorName: admin.name, user: { connect: { id: admin.id } }, createdAt: reviewed },
                            { type: "STATUS_CHANGED", message: "Open → In Progress", actorName: rajesh.name, createdAt: new Date(reviewed.getTime() + 20 * HOUR) },
                            ...(done
                                ? [{ type: "STATUS_CHANGED" as const, message: "In Progress → Completed: Pipe joint replaced and ceiling dried", actorName: rajesh.name, createdAt: new Date(reviewed.getTime() + 30 * HOUR) }]
                                : []),
                        ],
                    },
                },
            });
            workOrderId = wo.id;
        }

        const reviewedStatus = r.status === "APPROVED" || r.status === "REJECTED" || r.status === "CONVERTED";
        await prisma.workRequest.create({
            data: {
                companyId,
                requestNumber,
                title: r.title,
                description: `${r.title}. Please check as soon as possible.`,
                categoryId,
                priority: r.priority ?? null,
                status: r.status,
                ...place,
                requestedById: byResident ? resident.userId : rajesh.userId,
                requesterName: byResident ? resident.name : rajesh.name,
                requesterResidentId: byResident ? resident.id : null,
                requesterStaffId: byResident ? null : rajesh.id,
                reviewedById: reviewedStatus ? admin.id : null,
                reviewedAt: reviewedStatus ? reviewed : null,
                rejectionReason: r.reason ?? null,
                workOrderId,
                createdAt: created,
            },
        });
    }
    return WORK_REQUESTS.length;
}

// Run, then always close the connection
main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(() => prisma.$disconnect());