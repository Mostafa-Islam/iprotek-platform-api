/**
 * File: src/leasing/rent/arrears-restriction.service.ts
 * Purpose: Keeps the ARREARS restriction of a unit (core UnitRestriction, kind FACILITY_BOOKING) equal to THE rule in
 *          arrears-restriction.ts (Step 40, #11). Only ARREARS rows are set / cleared — a MANUAL block is never touched.
 *          - sync(tx, contractId): called in the SAME transaction by every write that can change the answer (schedule, payment,
 *            credit, void, cheque cleared / bounced, waive, activation, termination, expiry), after the write. It answers the
 *            change; the caller adds it to ITS one audit row (blockText / blockChanges).
 *          - runAll(): the timer's job (arrears-restriction.job.ts) — days pass and settings change without a write. Safe to
 *            run twice: an audit row (System) is written only when a block is really set or cleared. A company without the
 *            module, or with the setting off, gets its ARREARS blocks cleared (nobody could clear them otherwise).
 */
import { Injectable, Logger } from "@nestjs/common";
import { AuditService } from "../../audit/audit.service.js";
import type { AuditChanges } from "../../audit/audit-redact.js";
import { AUDIT_ENTITY, SYSTEM_ACTOR } from "../../audit/audit.types.js";
import { UnitRestrictionsService } from "../../locations/restrictions/unit-restrictions.service.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { SubscriptionsService } from "../../subscriptions/subscriptions.service.js";
import { addDaysIso } from "../contracts/lease-rules.js";
import { plain, toDateCol, type Tx } from "../leasing-scope.js";
import { ARREARS_REASON, isRestrictedForArrears, type ArrearsRestrictionSetting } from "./arrears-restriction.js";
import { OPEN_INSTALLMENT_STATUSES } from "./arrears-rules.js";
import { lockContract } from "./rent-scope.js";

const KEY = { kind: "FACILITY_BOOKING", source: "ARREARS" } as const;
// A renewal of a renewal of… (10-year leases at most: far below this)
const MAX_RENEWALS = 30;

export type BlockChange = "blocked" | "cleared" | null;
type Rule = { today: string; setting: ArrearsRestrictionSetting };

// For the caller's audit row: the end of the summary, and the field
export const blockText = (change: BlockChange) => (change === "blocked" ? " — facility bookings blocked (rent overdue)" : change === "cleared" ? " — facility bookings allowed again" : "");
export const blockChanges = (change: BlockChange): AuditChanges => (change ? { bookingsBlocked: { from: change === "cleared" ? ARREARS_REASON : null, to: change === "blocked" ? ARREARS_REASON : null } } : {});

@Injectable()
export class ArrearsRestrictionService {
    private readonly logger = new Logger("RentArrears");

    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly settings: SettingsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly restrictions: UnitRestrictionsService, // core: the rows
    ) { }

    // ---------- After a write (the caller's transaction, the lease is locked) ----------

    async sync(tx: Tx, contractId: string): Promise<BlockChange> {
        const c = await tx.contract.findUniqueOrThrow({ where: { id: contractId }, select: { companyId: true, kind: true } });
        if (c.kind !== "TENANT_LEASE") return null;
        const company = await tx.company.findUniqueOrThrow({ where: { id: c.companyId }, select: { code: true } });
        const rule = await this.rule(company.code);
        const units = await tx.contractUnit.findMany({ where: { contractId }, select: { unitId: true } });
        let change: BlockChange = null;
        for (const u of units) change = (await this.syncUnit(tx, c.companyId, u.unitId, rule)) ?? change; // a lease has exactly one unit
        return change;
    }

    // ---------- The timer ----------

    async runAll(): Promise<{ blocked: number; cleared: number }> {
        const total = { blocked: 0, cleared: 0 };
        const companies = await this.prisma.company.findMany({ where: { status: "ACTIVE" }, select: { id: true, code: true } });
        for (const company of companies) {
            try {
                const done = await this.runCompany(company);
                total.blocked += done.blocked;
                total.cleared += done.cleared;
            } catch (e) {
                this.logger.error(`${company.code}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return total;
    }

    async runCompany(company: { id: string; code: string }): Promise<{ blocked: number; cleared: number }> {
        const rule = await this.rule(company.code);
        if (!(await this.subscriptions.hasModule(company.code, "leasing"))) rule.setting = { ...rule.setting, restrictOnArrears: false };

        // Units to look at: blocked now, or with old open rent (on the lease itself or on one it renewed)
        const blocked = await this.prisma.unitRestriction.findMany({ where: { companyId: company.id, ...KEY }, select: { unitId: true } });
        const late = rule.setting.restrictOnArrears
            ? await this.prisma.contractUnit.findMany({
                  where: {
                      companyId: company.id,
                      contract: { is: { kind: "TENANT_LEASE", installments: { some: { status: { in: OPEN_INSTALLMENT_STATUSES }, dueDate: { lt: toDateCol(addDaysIso(rule.today, -rule.setting.restrictAfterDays))! } } } } },
                  },
                  select: { unitId: true },
              })
            : [];

        const total = { blocked: 0, cleared: 0 };
        for (const unitId of new Set([...blocked, ...late].map((r) => r.unitId))) {
            try {
                const change = await this.runUnit(company.id, unitId, rule);
                if (change) total[change]++;
            } catch (e) {
                this.logger.error(`${company.code} unit ${unitId}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return total;
    }

    // One unit in its own transaction: its leases are locked first, so a payment at the same moment waits (or is waited for)
    private runUnit(companyId: string, unitId: string, rule: Rule): Promise<BlockChange> {
        return this.prisma.$transaction(async (tx) => {
            const leases = await tx.contract.findMany({ where: { companyId, kind: "TENANT_LEASE", status: "ACTIVE", units: { some: { unitId } } }, select: { id: true }, orderBy: { id: "asc" } });
            for (const l of leases) await lockContract(tx, l.id);
            const change = await this.syncUnit(tx, companyId, unitId, rule);
            if (!change) return null; // nothing changed → no audit row
            const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { number: true, buildingId: true } });
            await this.audit.log(tx, {
                companyId,
                actor: SYSTEM_ACTOR,
                action: change === "blocked" ? "CREATE" : "DELETE",
                entityType: AUDIT_ENTITY.facilityUnitBlock,
                entityId: unitId,
                entityCode: unit.number,
                summary: change === "blocked" ? `Blocked facility bookings for ${unit.number}: rent overdue` : `Allowed facility bookings for ${unit.number} again`,
                changes: blockChanges(change),
                places: [{ buildingId: unit.buildingId, unitId }],
            });
            return change;
        });
    }

    // ---------- Private ----------

    private async rule(companyCode: string): Promise<Rule> {
        return { today: plain(await this.settings.companyToday(companyCode))!, setting: await this.settings.getSetting(companyCode, "rent") };
    }

    // Reads the rent again and sets / clears the ARREARS row; answers what changed
    private async syncUnit(tx: Tx, companyId: string, unitId: string, { today, setting }: Rule): Promise<BlockChange> {
        const restricted = setting.restrictOnArrears && (await this.hasOldArrears(tx, companyId, unitId, today, setting));
        if (restricted) {
            const id = await this.restrictions.set(tx, { ...KEY, companyId, unitId, reason: ARREARS_REASON, createdById: null, createdByName: SYSTEM_ACTOR.name });
            return id ? "blocked" : null;
        }
        return (await this.restrictions.clear(tx, { ...KEY, unitId })) === null ? null : "cleared";
    }

    private async hasOldArrears(tx: Tx, companyId: string, unitId: string, today: string, setting: ArrearsRestrictionSetting): Promise<boolean> {
        const active = await tx.contract.findMany({ where: { companyId, kind: "TENANT_LEASE", status: "ACTIVE", units: { some: { unitId } } }, select: { id: true, renewalOfId: true } });
        for (const lease of active) {
            // The lease and the ones it renews, one after the other (same tenant, so the debt stays theirs)
            const ids = [lease.id];
            let previous = lease.renewalOfId;
            while (previous && ids.length < MAX_RENEWALS) {
                ids.push(previous);
                previous = (await tx.contract.findUnique({ where: { id: previous }, select: { renewalOfId: true } }))?.renewalOfId ?? null;
            }
            const rows = await tx.rentInstallment.findMany({ where: { contractId: { in: ids }, status: { in: OPEN_INSTALLMENT_STATUSES } }, select: { status: true, dueDate: true, amount: true, paidAmount: true, waivedAmount: true } });
            if (isRestrictedForArrears(rows.map((r) => ({ ...r, dueDate: plain(r.dueDate)! })), today, setting)) return true;
        }
        return false;
    }
}
