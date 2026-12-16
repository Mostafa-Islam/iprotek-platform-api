/**
 * File: src/leasing/monthly-reports/monthly-reports.schema.ts
 * Purpose: The month ("YYYY-MM") of the monthly owner report routes: in the query of the list, in the path of one report.
 */
import { z } from "zod";

export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use the format YYYY-MM");
export const monthlyReportFilterSchema = z.object({ month: monthSchema.optional() }); // default: last month

export type MonthlyReportFilterDto = z.infer<typeof monthlyReportFilterSchema>;
