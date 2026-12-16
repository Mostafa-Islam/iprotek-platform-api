/**
 * File: src/common/date-text.ts
 * Purpose: Plain dates as text for emails and PDFs (CORE, Step 41) — the same look as the front end's formatDate ("05 Dec 2026").
 */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// "2026-12-05" → "05 Dec 2026"
export const dateText = (iso: string) => `${iso.slice(8, 10)} ${MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3)} ${iso.slice(0, 4)}`;

// "2026-12" → "December 2026"
export const monthText = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
