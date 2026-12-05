/**
 * File: src/common/current-company.decorator.ts
 * Purpose: @CurrentCompany() gives a route the company code of the caller.
 *          TEMPORARY: reads the "x-company-code" header (default IMS).
 *          After the auth step, it will read the company from the JWT token.
 */
import { createParamDecorator, ExecutionContext } from "@nestjs/common";

export const CurrentCompany = createParamDecorator(
    (_data: unknown, ctx: ExecutionContext): string => {
        // Get the HTTP request of this call
        const request = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined> }>();

        // Use the header if sent, otherwise the IMS company
        return request.headers["x-company-code"] ?? "TNT-0001";
    },
);