/**
 * File: src/common/pdf/pdf.ts
 * Purpose: Makes a PDF from a pdfmake document (CORE, Step 41) — the only file that knows pdfmake. No browser is needed.
 *          Font: Roboto (comes with pdfmake), Latin letters only. ⚠ pdfmake joins Arabic letters but prints the words in the wrong
 *          order (tested in Step 41), so PDFs are English only: names go through printableName().
 *          Documents can't load anything by themselves: no URLs, and only the font files from the disk.
 */
import { createRequire } from "node:module";
import { dirname, resolve, sep } from "node:path";
import pdfmake from "pdfmake";
import type { TDocumentDefinitions } from "pdfmake/interfaces.js";

const FONT_DIR = resolve(dirname(createRequire(import.meta.url).resolve("pdfmake/package.json")), "fonts", "Roboto");
const font = (name: string) => resolve(FONT_DIR, name);

pdfmake.setFonts({ Roboto: { normal: font("Roboto-Regular.ttf"), bold: font("Roboto-Medium.ttf"), italics: font("Roboto-Italic.ttf"), bolditalics: font("Roboto-MediumItalic.ttf") } });
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((path) => resolve(path).startsWith(FONT_DIR + sep));

export const renderPdf = (doc: TDocumentDefinitions): Promise<Buffer> => pdfmake.createPdf(doc).getBuffer();

// Arabic letters (also the presentation forms)
const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

export const isPrintable = (text: string) => !ARABIC.test(text);

export const ARABIC_NAME = "(Arabic name)";

// The English part of one name: "Ahmed Ali" → itself, "Ahmed Ali / <Arabic>" → "Ahmed Ali", Arabic only → null
function englishPart(name: string): string | null {
    if (!ARABIC.test(name)) return name.trim() || null;
    const part = name.split(/[/|()\n]| [-–—] /).find((p) => !ARABIC.test(p) && /[A-Za-z]{2}/.test(p));
    return part?.trim() ?? null;
}

// THE way a name gets into a PDF. names = every version we have (name, Arabic-name field…): the first English one; none → the
// code of the unit / agreement with "(Arabic name)", so a code never looks like a name
export function printableName(names: (string | null | undefined)[], code: string): string {
    for (const name of names) {
        const english = name && englishPart(name);
        if (english) return english;
    }
    return `${code} ${ARABIC_NAME}`.trim();
}
