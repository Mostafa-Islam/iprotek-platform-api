/**
 * File: src/maintenance/defects/defects.service.spec.ts
 * Purpose: Unit tests of DefectsService with a fake Prisma (Step 36):
 *          - assess: agrees with the rule → no reason; against the rule (or a period the rule didn't match) → 400 without a
 *            reason, saved with "override" in the audit row; several matching periods → choose one (400)
 *          - send: target date = today + the severity's days; a date in the past → 400; contractor = the period's vendor
 *          - joint inspection "not liable" needs defects.approve (403); "rectify" → INSPECTED with the new date
 *          - convert: once only (409 when the conditional link fails); back-charge needs a reason (400) and is flagged
 *          - scope: "own" looks only at defects I recorded / reported; outside → 404; a changed defect → 409
 *          Run: npm test
 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { AuditService } from "../../audit/audit.service.js";
import type { Actor, DataScope, DataScopeService } from "../../auth/data-scope.js";
import type { StorageService } from "../../common/storage/storage.service.js";
import type { UnitsService } from "../../locations/units/units.service.js";
import type { PrismaService } from "../../prisma/prisma.service.js";
import type { SettingsService } from "../../settings/settings.service.js";
import type { DlpPeriodsService } from "../dlp-periods/dlp-periods.service.js";
import type { WorkOrdersService } from "../work-orders/work-orders.service.js";
import type { PeriodCandidate } from "./defect-rules.js";
import { DefectsService } from "./defects.service.js";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const TODAY = d("2026-12-12");
const json = (v: unknown) => JSON.stringify(v);

// Fake Prisma with only the calls the service makes; $transaction runs the callback on the same fake
function fakePrisma() {
    const fn = () => vi.fn(async (..._args: unknown[]): Promise<unknown> => null);
    const prisma = {
        defect: { findFirst: fn(), updateMany: vi.fn(async () => ({ count: 1 })) },
        defectActivity: { create: fn() },
        defectInspection: { create: vi.fn(async () => ({ id: "insp-1" })), count: vi.fn(async () => 0) },
        dlpPeriod: { findUnique: fn() },
        vendor: { findUnique: vi.fn(async () => ({ name: "Al Jazeera Contracting" })) },
        $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prisma)),
    };
    return prisma;
}

const period = (over: Partial<PeriodCandidate> = {}): PeriodCandidate => ({
    id: "p1",
    code: "DLP-0001",
    vendorId: "v1",
    vendorName: "Al Jazeera Contracting",
    buildingId: "b1",
    levelIds: [],
    unitIds: [],
    handoverDate: d("2026-01-01"),
    endDate: d("2026-12-31"),
    status: "ACTIVE",
    ...over,
});

function setup(opts: { scope?: DataScope; permissions?: string[]; periods?: PeriodCandidate[] } = {}) {
    const scope = opts.scope ?? { kind: "all" };
    const prisma = fakePrisma();
    const audit = { log: vi.fn(async () => undefined) };
    const actor: Actor = { userId: "u-office", name: "Office", staffId: scope.kind === "own" ? scope.staffId : null, permissions: opts.permissions ?? ["*"], scope };
    // WorkOrdersService.create runs the caller's step inside "its" transaction (the same fake)
    const workOrders = {
        create: vi.fn(async (_c: string, _u: string, _dto: unknown, after: (tx: unknown, wo: { id: string; woNumber: string }, log: (m: string) => Promise<unknown>) => Promise<void>) => {
            await after(prisma, { id: "wo-1", woNumber: "WO-000100" }, async () => undefined);
            return { id: "wo-1", woNumber: "WO-000100" };
        }),
    };
    const service = new DefectsService(
        prisma as unknown as PrismaService,
        {} as UnitsService,
        { actor: vi.fn(async () => actor) } as unknown as DataScopeService,
        {
            companyToday: vi.fn(async () => TODAY),
            getSetting: vi.fn(async () => ({ targetDays: { LOW: 30, MEDIUM: 14, HIGH: 7, CRITICAL: 1 }, defaultDlpMonths: 12, requireInspectionBeforeRectified: false })),
        } as unknown as SettingsService,
        {} as StorageService,
        audit as unknown as AuditService,
        { candidatesFor: vi.fn(async () => opts.periods ?? [period()]) } as unknown as DlpPeriodsService,
        workOrders as unknown as WorkOrdersService,
    );
    return { service, prisma, audit, workOrders };
}

// A defect as CURRENT_SELECT reads it
const current = (over: Record<string, unknown> = {}) => ({
    id: "def-1",
    companyId: "c1",
    defectNumber: "DEF-000001",
    title: "Water leak in bathroom ceiling",
    description: "Water drips from the ceiling after the upstairs shower",
    categoryId: null,
    severity: "HIGH",
    status: "REPORTED",
    buildingId: "b1",
    levelId: "l3",
    unitId: "u301",
    source: "RESIDENT",
    reporterStaffId: null,
    reporterResidentId: "r1",
    reporterName: "Fatima",
    reportedOn: d("2026-06-15"),
    eligible: null,
    dlpPeriodId: null,
    vendorId: null,
    targetDate: null,
    workOrderId: null,
    updatedAt: d("2026-12-01"),
    ...over,
});

// The data the conditional update saved
const savedData = (prisma: ReturnType<typeof fakePrisma>) => (prisma.defect.updateMany.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
const auditSummary = (audit: { log: ReturnType<typeof vi.fn> }) => (audit.log.mock.calls[0] as unknown as [unknown, { summary: string }])[1].summary;

describe("assess", () => {
    it("confirms the rule's answer without a reason (the only matching period)", async () => {
        const { service, prisma, audit } = setup();
        prisma.defect.findFirst.mockResolvedValueOnce(current());
        await service.assess("TNT-0001", "u-office", "def-1", { eligible: true });
        expect(savedData(prisma)).toMatchObject({ status: "ELIGIBLE", eligible: true, dlpPeriodId: "p1", eligibilityOverridden: false });
        expect(auditSummary(audit)).toBe("Assessed defect DEF-000001: eligible under DLP-0001 (Al Jazeera Contracting)");
    });

    it("needs a reason to go against the rule, and writes the override in the audit row", async () => {
        // reported after the period ended → the rule says not eligible
        const { service, prisma, audit } = setup({ periods: [period({ endDate: d("2026-03-01") })] });
        prisma.defect.findFirst.mockResolvedValue(current());
        await expect(service.assess("TNT-0001", "u-office", "def-1", { eligible: true, dlpPeriodId: "p1", reason: "short" })).rejects.toThrow(BadRequestException);

        await service.assess("TNT-0001", "u-office", "def-1", { eligible: true, dlpPeriodId: "p1", reason: "Leak started before the end — resident's photos of 20 Feb" });
        expect(savedData(prisma)).toMatchObject({ eligible: true, eligibilityOverridden: true, dlpPeriodId: "p1" });
        expect(auditSummary(audit)).toContain('override of the rule ("Reported after the DLP ended on 01 Mar 2026 (DLP-0001)")');
    });

    it("needs a reason to refuse a covered defect (misuse)", async () => {
        const { service, prisma } = setup();
        prisma.defect.findFirst.mockResolvedValue(current());
        await expect(service.assess("TNT-0001", "u-office", "def-1", { eligible: false })).rejects.toThrow("Give the reason for the override");
        await service.assess("TNT-0001", "u-office", "def-1", { eligible: false, reason: "Damage caused by the tenant's own fit-out work" });
        expect(savedData(prisma)).toMatchObject({ status: "NOT_ELIGIBLE", eligible: false, dlpPeriodId: null, eligibilityOverridden: true });
    });

    it("asks which period when several match", async () => {
        const { service, prisma } = setup({ periods: [period(), period({ id: "p2", code: "DLP-0002" })] });
        prisma.defect.findFirst.mockResolvedValueOnce(current());
        await expect(service.assess("TNT-0001", "u-office", "def-1", { eligible: true })).rejects.toThrow("Choose the DLP period it is claimed under");
    });

    it("refuses a period of another building", async () => {
        const { service, prisma } = setup();
        prisma.defect.findFirst.mockResolvedValueOnce(current());
        await expect(service.assess("TNT-0001", "u-office", "def-1", { eligible: true, dlpPeriodId: "other" })).rejects.toThrow("Choose a DLP period of this building");
    });

    it("refuses a move the flow doesn't allow (409) and a defect changed meanwhile (409)", async () => {
        const { service, prisma } = setup();
        prisma.defect.findFirst.mockResolvedValueOnce(current({ status: "SENT" }));
        await expect(service.assess("TNT-0001", "u-office", "def-1", { eligible: true })).rejects.toThrow(ConflictException);

        prisma.defect.findFirst.mockResolvedValueOnce(current());
        prisma.defect.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(service.assess("TNT-0001", "u-office", "def-1", { eligible: true })).rejects.toThrow("was just changed by someone else");
    });
});

describe("send", () => {
    it("sends to the period's contractor with today + the severity's days", async () => {
        const { service, prisma, audit } = setup();
        prisma.defect.findFirst.mockResolvedValueOnce(current({ status: "ELIGIBLE", dlpPeriodId: "p1", severity: "HIGH" }));
        prisma.dlpPeriod.findUnique.mockResolvedValueOnce({ code: "DLP-0001", vendorId: "v1", vendor: { name: "Al Jazeera Contracting" } });
        await service.send("TNT-0001", "u-office", "def-1", {});
        expect(savedData(prisma)).toMatchObject({ status: "SENT", vendorId: "v1", targetDate: d("2026-12-19") });
        expect(auditSummary(audit)).toBe("Sent defect DEF-000001 to Al Jazeera Contracting — fix by 19 Dec 2026");
    });

    it("refuses a target date in the past", async () => {
        const { service, prisma } = setup();
        prisma.defect.findFirst.mockResolvedValueOnce(current({ status: "ELIGIBLE", dlpPeriodId: "p1" }));
        prisma.dlpPeriod.findUnique.mockResolvedValueOnce({ code: "DLP-0001", vendorId: "v1", vendor: { name: "X" } });
        await expect(service.send("TNT-0001", "u-office", "def-1", { targetDate: "2026-12-11" })).rejects.toThrow("can't be in the past");
    });
});

describe("joint inspection", () => {
    it("needs defects.approve to agree 'not the contractor's liability'", async () => {
        const { service, prisma } = setup({ permissions: ["defects.view", "defects.edit"] });
        prisma.defect.findFirst.mockResolvedValueOnce(current({ status: "SENT" }));
        const dto = { inspectedOn: "2026-12-10", attendees: ["Ahmed (IMS)"], findings: "Caused by blocked drain from tenant", agreedAction: "NOT_LIABLE" as const };
        await expect(service.addInspection("TNT-0001", "u-office", "def-1", dto)).rejects.toThrow(ForbiddenException);
    });

    it("records the inspection and moves to INSPECTED with the agreed date", async () => {
        const { service, prisma } = setup();
        prisma.defect.findFirst.mockResolvedValueOnce(current({ status: "SENT", targetDate: d("2026-12-15") }));
        const result = await service.addInspection("TNT-0001", "u-office", "def-1", {
            inspectedOn: "2026-12-12",
            attendees: ["Ahmed (IMS)", "Fatima (resident)"],
            contractorRep: "Ravi",
            findings: "Membrane failed at the shower tray",
            agreedAction: "RECTIFY",
            targetDate: "2026-12-20",
        });
        expect(result).toEqual({ ok: true, inspectionId: "insp-1" });
        expect(savedData(prisma)).toMatchObject({ status: "INSPECTED", targetDate: d("2026-12-20") });
        expect(json(prisma.defectInspection.create.mock.calls)).toContain('"agreedAction":"RECTIFY"');
    });
});

describe("convert", () => {
    const wo = { title: "Fix leak", buildingId: "b1", assigneeIds: [] };

    it("links the work order once (a second convert → 409)", async () => {
        const { service, prisma } = setup();
        prisma.defect.findFirst.mockResolvedValueOnce(current({ status: "NOT_ELIGIBLE", eligible: false }));
        expect(await service.convert("TNT-0001", "u-office", "def-1", wo)).toEqual({ workOrderId: "wo-1", woNumber: "WO-000100" });
        expect(savedData(prisma)).toEqual({ status: "CONVERTED", workOrderId: "wo-1", backCharge: false });

        prisma.defect.findFirst.mockResolvedValueOnce(current({ status: "NOT_ELIGIBLE", eligible: false }));
        prisma.defect.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(service.convert("TNT-0001", "u-office", "def-1", wo)).rejects.toThrow(ConflictException);
    });

    it("needs a reason for a back-charge (from the contractor's statuses) and flags it", async () => {
        const { service, prisma, audit } = setup();
        prisma.defect.findFirst.mockResolvedValue(current({ status: "SENT", vendorId: "v1" }));
        await expect(service.convert("TNT-0001", "u-office", "def-1", wo)).rejects.toThrow("Give the reason for the back-charge");
        await service.convert("TNT-0001", "u-office", "def-1", { ...wo, backChargeReason: "Contractor missed two target dates" });
        expect(savedData(prisma)).toMatchObject({ backCharge: true });
        expect(auditSummary(audit)).toContain("back-charge to Al Jazeera Contracting");
    });

    it("needs work-orders.create (403)", async () => {
        const { service } = setup({ permissions: ["defects.approve"] });
        await expect(service.convert("TNT-0001", "u-office", "def-1", wo)).rejects.toThrow(ForbiddenException);
    });
});

describe("data scope", () => {
    it("looks only at defects I recorded or reported (own), else 404", async () => {
        const { service, prisma } = setup({ scope: { kind: "own", userId: "u-tech", staffId: "s1" } });
        await expect(service.cancel("TNT-0001", "u-tech", "def-1", { reason: "duplicate" })).rejects.toThrow(NotFoundException);
        const where = json(prisma.defect.findFirst.mock.calls[0]);
        expect(where).toContain('"reportedById":"u-tech"');
        expect(where).toContain('"reporterStaffId":"s1"');
    });
});
