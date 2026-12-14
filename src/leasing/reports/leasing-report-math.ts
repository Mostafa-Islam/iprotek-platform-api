/**
 * File: src/leasing/reports/leasing-report-math.ts
 * Purpose: THE numbers of the Leasing reports (Step 38c), pure and unit-tested (leasing-report-math.spec.ts):
 *          - occupancy: leasable = leased + under offer + vacant (off-market units are not counted);
 *            vacancy rate = vacant ÷ leasable (null when nothing is leasable); days vacant = since the last lease ended
 *            (null = never leased). This is NOT the core occupancy (units with an ACTIVE resident).
 *          - pipeline: conversion = won ÷ (won + lost) — open enquiries don't count; average days from the enquiry to won
 *          - rent vs asking: the average difference of accepted / contracted offers in % of the asking rent
 *          - small helpers: counts by a label, counts per month ("2027-01")
 */
import { daysBetween } from "../contracts/lease-rules.js";

const round1 = (n: number) => Math.round(n * 10) / 10;
const pct = (part: number, whole: number) => (whole ? round1((part / whole) * 100) : null);

// ---------- Occupancy & vacancy ----------

export type UnitStateRow = { state: "LEASED" | "UNDER_OFFER" | "VACANT" | "OFF_MARKET"; buildingName: string; askingRent: number | null };

export function occupancyFigures(rows: UnitStateRow[]) {
    const n = (s: UnitStateRow["state"]) => rows.filter((r) => r.state === s).length;
    const leased = n("LEASED");
    const underOffer = n("UNDER_OFFER");
    const vacant = n("VACANT");
    const leasable = leased + underOffer + vacant;
    const asking = rows.filter((r) => r.state === "VACANT" && r.askingRent !== null).map((r) => r.askingRent!);
    return {
        units: rows.length,
        leasable,
        leased,
        underOffer,
        vacant,
        offMarket: n("OFF_MARKET"),
        vacancyRate: pct(vacant, leasable),
        avgAskingVacant: asking.length ? Math.round((asking.reduce((a, b) => a + b, 0) / asking.length) * 100) / 100 : null,
    };
}

// One line per building (sorted by name)
export function occupancyPerBuilding(rows: UnitStateRow[]) {
    const names = [...new Set(rows.map((r) => r.buildingName))].sort();
    return names.map((building) => ({ building, ...occupancyFigures(rows.filter((r) => r.buildingName === building)) }));
}

// Days a unit has been vacant: since its last lease ended (that day not counted); never leased → null
export const daysVacant = (lastEnd: string | null, today: string) => (lastEnd ? Math.max(0, daysBetween(lastEnd, today)) : null);

// ---------- Pipeline ----------

export type EnquiryReportRow = { status: string; source: string; createdAt: Date; closedAt: Date | null; officer: string | null; lostReason: string | null; viewings: number; offers: number };

export function pipelineFigures(rows: EnquiryReportRow[]) {
    const won = rows.filter((r) => r.status === "WON");
    const lost = rows.filter((r) => r.status === "LOST").length;
    const days = won.filter((r) => r.closedAt).map((r) => (r.closedAt!.getTime() - r.createdAt.getTime()) / 86_400_000);
    return {
        total: rows.length,
        open: rows.filter((r) => r.status === "NEW" || r.status === "VIEWING" || r.status === "OFFERED").length,
        won: won.length,
        lost,
        conversion: pct(won.length, won.length + lost),
        avgDaysToWin: days.length ? round1(days.reduce((a, b) => a + b, 0) / days.length) : null,
    };
}

// One line per group (source / officer): enquiries, viewings, offers, won, lost, conversion
export function pipelineBy(rows: EnquiryReportRow[], key: (r: EnquiryReportRow) => string) {
    const groups = new Map<string, EnquiryReportRow[]>();
    for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
    return [...groups.entries()]
        .map(([label, list]) => ({ label, enquiries: list.length, viewings: list.reduce((a, r) => a + r.viewings, 0), offers: list.reduce((a, r) => a + r.offers, 0), ...pick(pipelineFigures(list)) }))
        .sort((a, b) => b.enquiries - a.enquiries || a.label.localeCompare(b.label));
}
const pick = (f: ReturnType<typeof pipelineFigures>) => ({ won: f.won, lost: f.lost, conversion: f.conversion });

// Average (rent − asking) ÷ asking of offers with an asking rent, in % (negative = below asking); none → null
export function rentVsAsking(offers: { monthlyRent: number; askingRent: number | null }[]): number | null {
    const withAsking = offers.filter((o) => o.askingRent && o.askingRent > 0);
    if (!withAsking.length) return null;
    return round1((withAsking.reduce((a, o) => a + (o.monthlyRent - o.askingRent!) / o.askingRent!, 0) / withAsking.length) * 100);
}

// ---------- Helpers ----------

// Counts by a label, biggest first (ties by label)
export function countBy<T>(rows: T[], label: (r: T) => string) {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(label(r), (counts.get(label(r)) ?? 0) + 1);
    return [...counts.entries()].map(([l, value]) => ({ label: l, value })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}

// Counts per month of plain dates ("2027-01"), in date order
export function perMonth(dates: string[]) {
    const counts = new Map<string, number>();
    for (const d of dates) counts.set(d.slice(0, 7), (counts.get(d.slice(0, 7)) ?? 0) + 1);
    return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([label, value]) => ({ label, value }));
}
