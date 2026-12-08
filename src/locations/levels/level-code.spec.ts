/**
 * File: src/locations/levels/level-code.spec.ts
 * Purpose: Unit tests of level codes typed in an import file → stored code, order and default name.
 */
import { levelName, levelOrder, normalizeLevelCode } from "./level-code.js";

describe("level codes", () => {
    it("normalizes what people type", () => {
        expect(normalizeLevelCode("b1")).toBe("B1");
        expect(normalizeLevelCode("3")).toBe("03");
        expect(normalizeLevelCode("012")).toBe("12");
        expect(normalizeLevelCode(" g ")).toBe("G");
        expect(normalizeLevelCode("Roof")).toBeNull();
    });

    it("orders basements below ground and the roof above the top floor", () => {
        expect(levelOrder("B2", [])).toBe(-2);
        expect(levelOrder("G", [])).toBe(0);
        expect(levelOrder("07", [])).toBe(7);
        expect(levelOrder("R", [-1, 0, 1, 12])).toBe(13);
    });

    it("gives default names", () => {
        expect(levelName("B1")).toBe("Basement 1");
        expect(levelName("G")).toBe("Ground Floor");
        expect(levelName("03")).toBe("Level 3");
        expect(levelName("R")).toBe("Roof");
    });
});
