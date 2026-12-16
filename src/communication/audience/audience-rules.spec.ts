/**
 * File: src/communication/audience/audience-rules.spec.ts
 * Purpose: Unit tests of the audience rules: who is meant, covered places, the admin's own buildings.
 */
import { cleanTargets, groupsToTypes, inAudience, scopeProblem, typesToGroups, type AudienceShape, type Home } from "./audience-rules.js";

const home: Home = { type: "owner", buildingId: "A", levelId: "A1", unitId: "A101" };
const at = (buildingId: string, levelId: string | null = null, unitId: string | null = null) => ({ buildingId, levelId, unitId });
const audience = (over: Partial<AudienceShape> = {}): AudienceShape => ({ wholeCompany: false, residentTypes: [], targets: [], ...over });

describe("inAudience", () => {
    it("the whole company, a building, a level or a unit", () => {
        expect(inAudience(audience({ wholeCompany: true }), home)).toBe(true);
        for (const t of [at("A"), at("A", "A1"), at("A", "A1", "A101")]) expect(inAudience(audience({ targets: [t] }), home)).toBe(true);
        for (const t of [at("B"), at("A", "A2"), at("A", "A1", "A102")]) expect(inAudience(audience({ targets: [t] }), home)).toBe(false);
        expect(inAudience(audience({ targets: [at("B"), at("A")] }), home)).toBe(true); // any of them
    });

    it("nothing chosen = nobody", () => expect(inAudience(audience(), home)).toBe(false));

    it("is narrowed by resident type", () => {
        expect(inAudience(audience({ wholeCompany: true, residentTypes: ["owner"] }), home)).toBe(true);
        expect(inAudience(audience({ wholeCompany: true, residentTypes: ["master_tenant"] }), home)).toBe(false);
        expect(inAudience(audience({ targets: [at("A")], residentTypes: ["member"] }), home)).toBe(false);
    });
});

describe("resident groups", () => {
    it("family = members of owners and tenants; all three = everybody", () => {
        expect(groupsToTypes(["FAMILY"])).toEqual(["member", "tenant_member"]);
        expect(groupsToTypes(["FAMILY", "OWNER", "TENANT"])).toEqual([]);
        expect(groupsToTypes([])).toEqual([]);
        expect(typesToGroups(groupsToTypes(["TENANT", "OWNER"]))).toEqual(["OWNER", "TENANT"]);
        expect(typesToGroups([])).toEqual([]);
    });
});

describe("cleanTargets", () => {
    it("keeps the widest place once", () => {
        expect(cleanTargets([at("A", "A1", "A101"), at("A", "A1"), at("B", "B1", "B101"), at("B", "B1", "B101")])).toEqual([at("A", "A1"), at("B", "B1", "B101")]);
        expect(cleanTargets([at("A", "A1", "A101"), at("A", "A2"), at("A")])).toEqual([at("A")]);
    });
});

describe("scopeProblem", () => {
    const assigned = { kind: "assigned" as const, buildingIds: ["A"] };

    it("an admin of some buildings can't reach others or the whole company", () => {
        expect(scopeProblem(assigned, audience({ targets: [at("A"), at("A", "A1")] }))).toBeNull();
        expect(scopeProblem(assigned, audience({ targets: [at("A"), at("B")] }))).not.toBeNull();
        expect(scopeProblem(assigned, audience({ wholeCompany: true }))).not.toBeNull();
    });

    it("scope all may, scope own never", () => {
        expect(scopeProblem({ kind: "all" }, audience({ wholeCompany: true }))).toBeNull();
        expect(scopeProblem({ kind: "own", userId: "u", staffId: null }, audience({ targets: [at("A")] }))).not.toBeNull();
    });
});
