/**
 * File: src/assistant/knowledge/knowledge-text.spec.ts
 * Purpose: Tidy text, pieces that never lose or exceed anything, safe search queries in both languages.
 */
import { chunks, cleanText, searchQuery } from "./knowledge-text.js";

describe("cleanText", () => {
    it("removes control characters and extra space, keeps paragraphs", () => {
        expect(cleanText("Pool  rules\u0000\r\n\r\n\r\n\r\nNo\tglass \n here ")).toBe("Pool rules\n\nNo glass\nhere");
    });
});

describe("chunks", () => {
    it("keeps small paragraphs together up to the size", () => {
        expect(chunks("one\n\ntwo", 100)).toEqual(["one\n\ntwo"]);
        expect(chunks("a".repeat(60) + "\n\n" + "b".repeat(60), 100)).toEqual(["a".repeat(60), "b".repeat(60)]);
        expect(chunks("  ")).toEqual([]);
    });

    it("cuts long paragraphs at sentences, and text without any sentence at the size", () => {
        const parts = chunks("First sentence here. Second sentence here. Third one.", 25);
        expect(parts).toEqual(["First sentence here.", "Second sentence here.", "Third one."]);
        const hard = chunks("x".repeat(250), 100);
        expect(hard.every((c) => c.length <= 100)).toBe(true);
        expect(hard.join("")).toBe("x".repeat(250));
    });
});

describe("searchQuery", () => {
    it("searches any of the words, with their beginnings", () => {
        expect(searchQuery("When can I use the pools?")).toBe("use:* | pools:* | pool:*");
        expect(searchQuery("ما هي مواعيد المسبح")).toBe("مواعيد:* | المواعيد:* | المسبح:* | مسبح:*");
    });

    it("is always safe: no operators get through, nothing to search → null", () => {
        expect(searchQuery("pool & !gym | (x) 'drop' :*")).toBe("pool:* | gym:* | drop:*");
        expect(searchQuery("?! the")).toBeNull();
    });
});
