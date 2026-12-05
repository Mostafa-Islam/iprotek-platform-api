/**
 * File: src/common/current-company.decorator.ts
 * Purpose: @CurrentCompany() gives a route the company code of the logged-in user.
 *          Comes from the JWT, so a user can never ask for another company's data.
 */
import { createParamDecorator, ForbiddenException, type ExecutionContext } from "@nestjs/common";
import type { AuthRequest } from "../auth/auth.types.js";

export const CurrentCompany = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
    const user = ctx.switchToHttp().getRequest<AuthRequest>().user;

    // Platform admins have no company (their portal comes later)
    if (!user?.companyCode) throw new ForbiddenException("This account is not linked to a company");

    return user.companyCode;
});