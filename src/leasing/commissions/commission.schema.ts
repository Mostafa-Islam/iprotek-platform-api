/**
 * File: src/leasing/commissions/commission.schema.ts
 * Purpose: Rules for the commission routes (Step 40): list filters, "paid to the agent". Cancelling uses the shared reasonSchema.
 */
import { z } from "zod";
import { COMMISSION_PAYERS } from "../../settings/settings.registry.js";
import { plainDate, statusList } from "../leasing.schema.js";
import { OWNER_PAYMENT_METHODS } from "../owner-billing/owner-billing.schema.js";
import { reference } from "../rent/rent.schema.js";
import { COMMISSION_STATUSES } from "./commission-status.js";

export const payCommissionSchema = z.object({ paidOn: plainDate, method: z.enum(OWNER_PAYMENT_METHODS, "Select how it was paid"), reference });

// GET /commissions?view=due&status=A,B&payer=&contractId=&agentId=&buildingId=&search= (view=due: still to pay to the agent)
export const commissionFilterSchema = z.object({
    view: z.enum(["due"]).optional(),
    status: statusList(COMMISSION_STATUSES),
    payer: z.enum(COMMISSION_PAYERS).optional(),
    contractId: z.uuid().optional(),
    agentId: z.uuid().optional(),
    buildingId: z.uuid().optional(),
    search: z.string().trim().max(100).optional(),
});

export type PayCommissionDto = z.infer<typeof payCommissionSchema>;
export type CommissionFilterDto = z.infer<typeof commissionFilterSchema>;
