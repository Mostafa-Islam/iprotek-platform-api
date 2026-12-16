/**
 * File: src/communication/rich-text.spec.ts
 * Purpose: Unit tests of the text format: the marks, and that typed HTML or an unsafe link can never become code.
 */
import { parseRichText, richTextToHtml, safeLink } from "./rich-text.js";

describe("safeLink", () => {
    it("accepts https and mailto only", () => {
        expect(safeLink("https://ims.qa/pool?x=1&y=2")).toBe("https://ims.qa/pool?x=1&y=2");
        expect(safeLink("mailto:help@ims.qa")).toBe("mailto:help@ims.qa");
        for (const bad of [
            "javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "data:text/html,<script>", "vbscript:x",
            "http://ims.qa", "//ims.qa", "/settings", "https://", "https://bank.qa@evil.com", 'https://ims.qa/"onclick="x', "mailto:a@b.qa?bcc=c@d.qa",
        ]) expect(safeLink(bad), bad).toBeNull();
    });
});

describe("richTextToHtml", () => {
    it("draws bold, lists and links", () => {
        const html = richTextToHtml("Hello **all**\nsecond line\n\n- one\n- [two](https://ims.qa)");
        expect(html).toContain("Hello <strong>all</strong><br>second line</p>");
        expect(html).toMatch(/<ul[^>]*><li[^>]*>one<\/li><li[^>]*><a href="https:\/\/ims.qa" target="_blank" rel="noopener noreferrer"[^>]*>two<\/a><\/li><\/ul>/);
    });

    it("shows a typed <script> as text", () => {
        const html = richTextToHtml('<script>alert("x")</script>\n- <img src=x onerror=alert(1)>\n**<b>**');
        expect(html).not.toMatch(/<script|<img|<b>/i);
        expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    });

    it("never makes a link of javascript: (the text stays as typed)", () => {
        const html = richTextToHtml("[click](javascript:alert) and **[here](JAVASCRIPT:x)**");
        expect(html).not.toContain("<a ");
        expect(html).not.toContain("href");
        expect(html).toContain("[click](javascript:alert)");
    });

    it("escapes the text and the address of a link", () => {
        const html = richTextToHtml("[<i>go</i>](https://ims.qa/?a=1&b=2)");
        expect(html).toContain('href="https://ims.qa/?a=1&amp;b=2"');
        expect(html).toContain("&lt;i&gt;go&lt;/i&gt;");
    });
});

describe("parseRichText", () => {
    it("keeps unfinished marks as text", () => {
        expect(parseRichText("**open [x](")).toEqual([{ type: "paragraph", lines: [[{ type: "text", text: "**open [x](", bold: false }]] }]);
    });

    it("stays fast on hostile input", () => {
        const started = Date.now();
        for (const s of ["[".repeat(20_000), "**".repeat(10_000), "[a](".repeat(5_000)]) parseRichText(s);
        expect(Date.now() - started).toBeLessThan(500);
    });
});
