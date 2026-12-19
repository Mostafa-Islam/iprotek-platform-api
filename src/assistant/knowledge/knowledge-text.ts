/**
 * File: src/assistant/knowledge/knowledge-text.ts
 * Purpose: Text work of the knowledge base (Step 44), pure and unit-tested (knowledge-text.spec.ts):
 *          - cleanText(): what a PDF / text file gives → tidy text
 *          - chunks(): pieces of about 1,200 characters, cut at paragraphs or sentences
 *          - searchQuery(): the words of a question → a PostgreSQL text query ("any of these words"), English and Arabic
 */
export const CHUNK_SIZE = 1_200;
export const MAX_TEXT = 400_000; // characters of one document

export const cleanText = (text: string) =>
    text
        .replace(/\r\n?/g, "\n")
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ")
        .replace(/[ \t ]+/g, " ")
        .replace(/ ?\n ?/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

export function chunks(text: string, size = CHUNK_SIZE): string[] {
    const out: string[] = [];
    let current = "";
    const push = () => {
        if (current.trim()) out.push(current.trim());
        current = "";
    };
    for (const paragraph of text.split(/\n{2,}/)) {
        // A paragraph longer than a piece is cut at sentence ends, a sentence that is still too long at any place
        const parts = paragraph.length <= size ? [paragraph] : (paragraph.match(/[^.!?؟\n]+[.!?؟\n]*\s*/g) ?? [paragraph]).flatMap((s) => (s.length <= size ? [s] : (s.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? [])));
        for (const [i, part] of parts.entries()) {
            const joint = current && i === 0 ? "\n\n" : "";
            if (current.length + joint.length + part.length > size) push();
            current += (current && i === 0 ? "\n\n" : "") + part;
        }
    }
    push();
    return out;
}

// Words that say nothing about the topic
const STOP = new Set(["the", "and", "for", "are", "can", "what", "when", "where", "how", "who", "does", "with", "you", "your", "have", "this", "that", "there", "from", "our", "my", "is", "it", "in", "on", "of", "to", "do", "an", "في", "من", "على", "الى", "إلى", "عن", "هل", "ما", "هو", "هي", "متى", "أين", "كيف", "هذا", "هذه"]);

// Only letters and digits survive, so the result is always a valid query. "book" also finds "booking" (:*); Arabic words also without "ال"
export function searchQuery(text: string): string | null {
    const words = (text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !STOP.has(w)).slice(0, 20);
    const all = new Set(words.flatMap((w) => (/^ال.{3,}/.test(w) ? [w, w.slice(2)] : /^[؀-ۿ]{3,}$/.test(w) ? [w, `ال${w}`] : w.length > 4 && w.endsWith("s") ? [w, w.slice(0, -1)] : [w])));
    return all.size ? [...all].map((w) => `${w}:*`).join(" | ") : null;
}
