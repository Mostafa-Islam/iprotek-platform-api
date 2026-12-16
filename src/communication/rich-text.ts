/**
 * File: src/communication/rich-text.ts
 * Purpose: THE text format of announcements, newsletters and events (Step 42), pure and unit-tested (rich-text.spec.ts).
 *          Bodies are stored as typed text with three simple marks, NEVER as HTML:
 *            **bold**   ·   lines starting with "- " = a list   ·   [text](https://…) or [text](mailto:…) = a link
 *          - parseRichText() → blocks of plain data; the front end draws them as React elements
 *          - richTextToHtml() → HTML for emails: every piece of text and every address goes through esc(), so a typed
 *            <script> is only text
 *          - safeLink(): https and mailto only; anything else (javascript:, http:, data:…) is not a link — the text stays as typed
 *          ⚠ parseRichText + safeLink are copied in the front end features/communication/rich-text.ts — change both.
 */
import { esc } from "../email/templates/layout.js";

export type Inline = { type: "text"; text: string; bold: boolean } | { type: "link"; text: string; href: string; bold: boolean };
export type Block = { type: "paragraph"; lines: Inline[][] } | { type: "list"; items: Inline[][] };

// The address to use, or null = not a safe link
export function safeLink(url: string): string | null {
    // No spaces, control characters, quotes or < > anywhere
    // eslint-disable-next-line no-control-regex
    if (/[\s\u0000-\u001f\u007f"'`<>\\]/.test(url)) return null;
    if (/^mailto:[^@?:/]+@[^@?:/]+$/i.test(url)) return url;
    if (!/^https:\/\//i.test(url)) return null;
    try {
        const parsed = new URL(url);
        // "https://bank.qa@evil.com" shows one site and opens another
        return parsed.protocol === "https:" && parsed.hostname && !parsed.username && !parsed.password ? url : null;
    } catch {
        return null;
    }
}

// One line → bold, links and text. Bold may hold links.
const MARKS = /\*\*([^*\n]+)\*\*|\[([^[\]\n]+)\]\(([^()\s]+)\)/g;

export function parseInline(line: string, bold = false): Inline[] {
    const out: Inline[] = [];
    const text = (value: string) => {
        if (value) out.push({ type: "text", text: value, bold });
    };
    let last = 0;
    for (const m of line.matchAll(MARKS)) {
        const href = m[3] ? safeLink(m[3]) : null;
        if (m[3] && !href) continue; // not a safe link: stays in the text as typed
        text(line.slice(last, m.index));
        if (href) out.push({ type: "link", text: m[2], href, bold });
        else out.push(...parseInline(m[1], true));
        last = m.index + m[0].length;
    }
    text(line.slice(last));
    return out;
}

export function parseRichText(body: string): Block[] {
    const blocks: Block[] = [];
    let open: Block | null = null; // the block the next line may join
    for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
        const line = raw.trim();
        if (!line) {
            open = null;
        } else if (line.startsWith("- ")) {
            if (open?.type !== "list") blocks.push((open = { type: "list", items: [] }));
            open.items.push(parseInline(line.slice(2).trim()));
        } else {
            if (open?.type !== "paragraph") blocks.push((open = { type: "paragraph", lines: [] }));
            open.lines.push(parseInline(line));
        }
    }
    return blocks;
}

// ---------- HTML for emails ----------

const inlineHtml = (parts: Inline[]) =>
    parts
        .map((p) => {
            const html = p.type === "link" ? `<a href="${esc(p.href)}" target="_blank" rel="noopener noreferrer" style="color:#1d4ed8">${esc(p.text)}</a>` : esc(p.text);
            return p.bold ? `<strong>${html}</strong>` : html;
        })
        .join("");

// dir="auto": Arabic text reads right to left
export const richTextToHtml = (body: string) =>
    parseRichText(body)
        .map((b) =>
            b.type === "list"
                ? `<ul dir="auto" style="margin:0 0 14px;padding:0 20px">${b.items.map((i) => `<li style="margin:0 0 4px">${inlineHtml(i)}</li>`).join("")}</ul>`
                : `<p dir="auto" style="margin:0 0 14px">${b.lines.map(inlineHtml).join("<br>")}</p>`,
        )
        .join("");
