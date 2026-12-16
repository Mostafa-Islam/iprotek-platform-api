/**
 * File: src/email/templates/layout.ts
 * Purpose: The frame of every email (simple HTML with inline styles — mail programs ignore style sheets) and small helpers.
 *          Every value typed by a person goes through esc(): a name can never add HTML to an email.
 */
const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (text: string) => text.replace(/[&<>"']/g, (c) => ENTITIES[c]);

// html = already escaped
export const paragraph = (html: string) => `<p style="margin:0 0 14px">${html}</p>`;

// Label / value lines (escaped here)
export const facts = (rows: [string, string][]) =>
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;width:100%;border-collapse:collapse">${rows
        .map(([label, value]) => `<tr><td style="padding:8px 0;border-bottom:1px solid #e5e7eb;color:#6b7280">${esc(label)}</td><td style="padding:8px 0;border-bottom:1px solid #e5e7eb;text-align:right;font-weight:600">${esc(value)}</td></tr>`)
        .join("")}</table>`;

// company = the name shown on top and in the footer; phone = how to reach the office; body = already escaped
export function emailLayout(o: { company: string; phone?: string | null; title: string; body: string }): string {
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(o.title)}</title></head>
<body style="margin:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111827">
<div style="max-width:560px;margin:0 auto;padding:24px">
<p style="margin:0 0 12px;font-size:16px;font-weight:700">${esc(o.company)}</p>
<div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:24px">
<h1 style="margin:0 0 16px;font-size:18px">${esc(o.title)}</h1>
${o.body}
</div>
<p style="margin:12px 0 0;font-size:12px;color:#6b7280">Sent by ${esc(o.company)}${o.phone ? ` · ${esc(o.phone)}` : ""}</p>
</div></body></html>`;
}
