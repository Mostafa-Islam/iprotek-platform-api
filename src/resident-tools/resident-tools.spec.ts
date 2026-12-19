/**
 * File: src/resident-tools/resident-tools.spec.ts
 * Purpose: Who may use which tool, and which unit an action may be for: a moved-out resident gets nothing, a resident with two units can
 *          only act on their own two.
 */
import type { ResidentHome } from "../residents/resident-home.js";
import { chooseHome, toolsFor } from "./resident-tools.js";

const home = (unitNumber: string): ResidentHome => ({ residentId: `r-${unitNumber}`, userId: "u1", name: "Sara", type: "owner", companyId: "c1", companyCode: "TNT-1", unitId: `unit-${unitNumber}`, unitNumber, levelId: "l1", buildingId: "b1", buildingName: "Tower" });
const tools = [
    { name: "zeta" },
    { name: "requests", module: "maintenance", permission: "work-requests.view" },
    { name: "book", module: "facilities", permission: "bookings.create", needsLogin: true },
];
const names = (t: { name: string }[]) => t.map((x) => x.name);

describe("toolsFor", () => {
    const everything = ["maintenance", "facilities"];

    it("gives a moved-out resident NO tools, whatever their role still allows", () => {
        expect(toolsFor(tools, { homes: [], userId: "u1", permissions: ["*"] }, everything)).toEqual([]);
        expect(toolsFor(tools, { homes: [], userId: null, permissions: null }, everything)).toEqual([]);
    });

    it("follows the company's modules and the login's permissions, in a stable order", () => {
        const ctx = { homes: [home("U-1")], userId: "u1", permissions: ["work-requests.view"] };
        expect(names(toolsFor(tools, ctx, everything))).toEqual(["requests", "zeta"]);
        expect(names(toolsFor(tools, ctx, []))).toEqual(["zeta"]);
        expect(names(toolsFor(tools, { ...ctx, permissions: ["*"] }, everything))).toEqual(["book", "requests", "zeta"]);
    });

    it("keeps tools that need a login away from somebody known only by phone", () => {
        expect(names(toolsFor(tools, { homes: [home("U-1")], userId: null, permissions: null }, everything))).toEqual(["requests", "zeta"]);
    });
});

describe("chooseHome: a resident with two units", () => {
    const homes = [home("U-0301"), home("U-0502")];

    it("may name either of their own units", () => {
        expect(chooseHome(homes, "U-0301")).toEqual({ home: homes[0] });
        expect(chooseHome(homes, " u-0502 ")).toEqual({ home: homes[1] });
    });

    it("can never act on another unit", () => {
        for (const other of ["U-0999", "U-03", "unit-U-0301", "r-U-0502", "*"]) expect(chooseHome(homes, other)).toHaveProperty("problem");
        expect(chooseHome([homes[0]], "U-0502")).toHaveProperty("problem");
    });

    it("is asked which one; one unit needs no question; no unit is refused", () => {
        expect(chooseHome(homes, undefined)).toEqual({ problem: "Ask which unit it is for: U-0301, U-0502" });
        expect(chooseHome([homes[0]], "")).toEqual({ home: homes[0] });
        expect(chooseHome([], "U-0301")).toHaveProperty("problem");
    });
});
