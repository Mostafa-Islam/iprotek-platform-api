/**
 * File: scripts/import-samples.ts
 * Purpose: Writes sample Excel files for testing bulk import against the SEEDED IMS demo data
 *          (codes like BLD-003, HVACP, REP, Main Store, VEN-0001). No database needed.
 *          Each file has a "Data" sheet (good rows + rows with mistakes) and an "Expected" sheet that says
 *          what the review step should show for every row.
 *          Run: npm run import:samples   → samples/import/*.xlsx
 *          Order: import units.xlsx BEFORE residents.xlsx (residents use units made by the units file).
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";

type Sample = { file: string; headers: string[]; rows: { cells: string[]; expect: string }[] };

const SAMPLES: Sample[] = [
    {
        file: "units.xlsx",
        headers: ["Building code", "Level code", "Level name", "Unit number", "Category", "Type", "Area (m²)"],
        rows: [
            { cells: ["BLD-003", "08", "", "U-0809", "Unit", "Apartment", "95"], expect: "OK" },
            { cells: ["BLD-003", "8", "", "U-0810", "Unit", "Office", ""], expect: 'OK ("8" = level 08)' },
            { cells: ["BLD-003", "R", "Roof Deck", "A-R01", "Common Area", "Water Tanks", ""], expect: "OK — creates the Roof level (BLD-003 has none)" },
            { cells: ["BLD-003", "08", "", "U-0801", "Unit", "Apartment", ""], expect: "Error: unit number already used" },
            { cells: ["BLD-999", "01", "", "U-0101", "Unit", "Apartment", ""], expect: 'Error: Building "BLD-999" not found' },
            { cells: ["BLD-003", "X1", "", "U-X101", "Unit", "Apartment", ""], expect: "Error: not a level code" },
            { cells: ["BLD-003", "08", "", "U-0811", "Unit", "Villa", ""], expect: "Error: not a unit type" },
            { cells: ["BLD-003", "08", "", "u-0809", "Unit", "Apartment", ""], expect: "Error: same building and unit number as row 2" },
        ],
    },
    {
        file: "residents.xlsx",
        headers: ["Building code", "Unit number", "Type", "Name", "Email", "Phone", "ID type", "ID number", "App member", "Move-in date", "Lease start", "Lease end", "Tags"],
        rows: [
            { cells: ["BLD-003", "U-0809", "Unit Owner", "Khalid Al-Thani", "khalid.import@example.com", "55112233", "QID", "28563412345", "Yes", "2026-01-15", "", "", "VIP"], expect: "OK" },
            { cells: ["BLD-003", "U-0809", "Unit Member", "Noor Al-Thani", "", "+974 55112234", "", "", "No", "", "", "", ""], expect: "OK (the owner on row 2 counts)" },
            { cells: ["BLD-003", "U-0810", "Master Tenant", "Acme Trading W.L.L.", "acme.import@example.com", "44556677", "", "", "", "", "2026-02-01", "2027-01-31", ""], expect: "OK" },
            { cells: ["BLD-003", "U-0810", "Tenant Member", "Ravi Menon", "", "+91 9876543210", "Passport", "Z1234567", "", "", "01/02/2026", "31/01/2027", ""], expect: "OK (day-first dates)" },
            { cells: ["BLD-003", "U-0809", "Unit Owner", "Second Owner", "", "55112235", "", "", "", "", "", "", ""], expect: "Error: U-0809 already has a Unit Owner" },
            { cells: ["BLD-003", "A-R01", "Unit Owner", "Roof Owner", "", "55112236", "", "", "", "", "", "", ""], expect: "Error: common area" },
            { cells: ["BLD-003", "U-0809", "Unit Member", "Bad QID", "", "55112237", "QID", "1234", "", "", "", "", ""], expect: "Error: QID must be 11 digits" },
            { cells: ["BLD-003", "U-0809", "Unit Member", "Lease Member", "", "55112238", "", "", "", "", "2026-01-01", "", ""], expect: "Error: lease dates are only for tenants" },
            { cells: ["BLD-003", "U-0810", "Tenant Member", "Same Email", "KHALID.import@example.com", "55112239", "", "", "", "", "", "", ""], expect: "Error: same email as row 2" },
        ],
    },
    {
        file: "staff.xlsx",
        headers: ["Name", "Job title", "Department", "Phone", "Email", "ID type", "ID number", "Skills", "Building codes"],
        rows: [
            { cells: ["Imran Sheikh", "Electrician", "Maintenance", "55220011", "imran.import@example.com", "QID", "29856312345", "Electrical, General", "BLD-001, BLD-002"], expect: "OK → EMP code on import" },
            { cells: ["Maria Santos", "Cleaner", "Housekeeping", "+974 55220012", "", "Passport", "P9876543", "cleaning", "BLD-003"], expect: "OK (skills any case)" },
            { cells: ["Joseph Thomas", "Plumber", "Maintenance", "55220013", "joseph.import@example.com", "", "", "Plumbing", ""], expect: "OK (no buildings)" },
            { cells: ["Bad Phone", "Technician", "Maintenance", "+974 1234", "", "", "", "", ""], expect: "Error: Qatar numbers have 8 digits" },
            { cells: ["Bad Skill", "Technician", "Maintenance", "55220015", "", "", "", "Welding", "BLD-009"], expect: "Error: unknown skill + building not found" },
            { cells: ["Same Email", "Technician", "Maintenance", "55220016", "IMRAN.import@example.com", "", "", "", ""], expect: "Error: same email as row 2" },
            { cells: ["No Title", "", "Maintenance", "55220017", "", "QID", "", "", ""], expect: "Error: job title required (+ ID number missing)" },
        ],
    },
    {
        file: "assets.xlsx",
        headers: ["Name", "Category code", "Building code", "Level code", "Unit number", "Brand", "Model", "Serial number", "Supplier", "Purchase date", "Purchase cost (QAR)", "Install date", "Warranty expiry", "Status", "Criticality", "Notes"],
        rows: [
            { cells: ["Split AC Unit 3B", "HVAC", "BLD-001", "03", "U-0302", "Daikin", "FTKF50", "SN-IMP-001", "Gulf Cooling", "2025-06-01", "3900", "2025-06-10", "2027-06-10", "Active", "Medium", ""], expect: "OK → AST code on import" },
            { cells: ["Booster Pump 2", "PUMP", "BLD-002", "", "", "Grundfos", "CR10", "", "", "", "", "", "", "", "High", "Plant room"], expect: "OK (no level / unit)" },
            { cells: ["Ceiling Fan", "ELEC", "BLD-001", "", "U-0401", "", "", "", "", "", "", "", "", "Out of Service", "", ""], expect: "OK (level taken from the unit)" },
            { cells: ["Wrong Category", "XYZ", "BLD-001", "", "", "", "", "", "", "", "", "", "", "", "", ""], expect: "Error: no asset category XYZ" },
            { cells: ["Busy Asset", "HVAC", "BLD-001", "", "", "", "", "", "", "", "", "", "", "Under Maintenance", "", ""], expect: "Error: Under Maintenance is set by work orders" },
            { cells: ["Wrong Floor", "HVAC", "BLD-001", "05", "U-0301", "", "", "", "", "", "", "", "", "", "", ""], expect: "Error: U-0301 is not on level 05" },
            { cells: ["Bad Date", "HVAC", "BLD-001", "", "", "", "", "", "", "2025-02-30", "-5", "", "", "", "Severe", ""], expect: "Error: date, cost and criticality" },
        ],
    },
    {
        file: "vendors.xlsx",
        headers: ["Name", "Contact person", "Phone", "Email", "CR number", "Services", "Address", "Notes"],
        rows: [
            { cells: ["Qatar Cool Tech W.L.L.", "Faisal Ahmed", "44330011", "sales@qcooltech.example", "145236", "REP, SERV", "Zone 56, Street 950, Building 8", ""], expect: "OK → VEN code on import" },
            { cells: ["Al Noor Cleaning", "", "+974 44330012", "", "98765/2", "clean", "", "Night shifts"], expect: "OK (service by code any case)" },
            { cells: ["Gulf Breeze HVAC Contracting", "", "44330013", "", "", "", "", ""], expect: "Error: a vendor with that name already exists" },
            { cells: ["Bad CR", "", "44330014", "", "12-34", "", "", ""], expect: "Error: CR number format" },
            { cells: ["Bad Service", "", "4433", "", "", "HVAC", "", ""], expect: "Error: phone 8 digits + HVAC is an ASSET category" },
            { cells: ["qatar cool tech w.l.l.", "", "44330016", "", "", "", "", ""], expect: "Error: same name as row 2" },
        ],
    },
    {
        file: "parts.xlsx",
        headers: ["Name", "Category code", "Part number", "Brand", "Unit", "Unit cost (QAR)", "Reorder level", "Default vendor", "Opening stock store", "Opening stock quantity", "Notes"],
        rows: [
            { cells: ["Fan motor 1/4 HP", "HVACP", "FM-025", "Daikin", "Pcs", "185", "2", "VEN-0001", "Main Store", "6", ""], expect: "OK → PRT code + Opening stock receipt 6 pcs" },
            { cells: ["Pipe sealant", "CONS", "", "Loctite", "Liter", "35.5", "1.5", "Pearl Plumbing Solutions", "Workshop Store", "4.25", ""], expect: "OK (vendor by name, decimals for liters)" },
            { cells: ["MCB 16A", "ELECP", "MCB-16", "Schneider", "pcs", "22", "10", "", "", "", "No opening stock"], expect: "OK (no stock)" },
            { cells: ["Half box", "HW", "", "", "Box", "10", "", "", "Main Store", "2.5", ""], expect: "Error: whole numbers for box" },
            { cells: ["Old vendor part", "HW", "", "", "Pcs", "10", "", "Old Town Electricals", "", "", ""], expect: "Error: vendor is inactive" },
            { cells: ["Asset category", "ELEC", "", "", "Pcs", "10", "", "", "Old Store", "3", ""], expect: "Error: ELEC is not a part category + store not found" },
            { cells: ["No price", "HVACP", "", "", "Pcs", "", "", "", "Main Store", "", ""], expect: "Error: unit cost required + opening quantity missing" },
        ],
    },
];

async function main() {
    const folder = join(process.cwd(), "samples", "import");
    mkdirSync(folder, { recursive: true });

    for (const sample of SAMPLES) {
        const wb = new ExcelJS.Workbook();

        // Data sheet: header row + the rows (Excel row numbers start at 2)
        const data = wb.addWorksheet("Data");
        data.addRow(sample.headers).font = { bold: true };
        sample.headers.forEach((_, i) => {
            data.getColumn(i + 1).numFmt = "@"; // keep "08", phones and IDs as text
            data.getColumn(i + 1).width = 18;
        });
        sample.rows.forEach((r) => data.addRow(r.cells));

        // Expected sheet: what the review step should show (ignored by the import)
        const expected = wb.addWorksheet("Expected");
        expected.addRow(["Row", "Expected in the review"]).font = { bold: true };
        expected.getColumn(2).width = 70;
        sample.rows.forEach((r, i) => expected.addRow([i + 2, r.expect]));

        await wb.xlsx.writeFile(join(folder, sample.file));
        console.log(`samples/import/${sample.file}: ${sample.rows.length} rows`);
    }
}

void main();
