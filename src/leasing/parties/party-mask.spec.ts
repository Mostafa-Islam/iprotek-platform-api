/**
 * File: src/leasing/parties/party-mask.spec.ts
 * Purpose: Checks the ID number mask used in party lists. Run: npm test
 */
import { maskIdNumber } from "./party-mask.js";

describe("maskIdNumber", () => {
    it("keeps only the last 4 characters", () => {
        expect(maskIdNumber("28763412345")).toBe("•••2345");
        expect(maskIdNumber("1234")).toBe("•••"); // too short to show any of it
        expect(maskIdNumber(null)).toBeNull();
        expect(maskIdNumber("")).toBeNull();
    });
});
