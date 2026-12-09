/**
 * File: src/platform/support.service.ts
 * Purpose: "Enter company" for iProtek staff (support visits):
 *          - enter: mode from the platform role (Owner → FULL, reason ≥ 10 characters required;
 *            Support → READ_ONLY, reason optional); ends the user's other open visit (one at a time);
 *            SupportSession row + a 1-hour support token { kind: "support", sessionId, mode, company }.
 *          - end ("Exit"): the session ends → its token stops working at once (PortalGuard).
 *          - log: the company's visits with every request made (SupportAction, written by PortalGuard).
 */
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import type { JwtPayload } from "../auth/auth.types.js";
import { FULL_REASON_MIN, SUPPORT_MODE, SUPPORT_SESSION_MS } from "../auth/platform-permissions.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { FULL_REASON_MESSAGE, type EnterCompanyDto } from "./platform.schema.js";

// Visits shown on the company page, and requests per visit
const LOG_SESSIONS = 20;
const LOG_ACTIONS = 200;

@Injectable()
export class SupportService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly jwt: JwtService, // global JwtModule
    ) { }

    // Starts a visit and returns its 1-hour token (the front end keeps it in its own cookie)
    async enter(platformUserId: string, companyId: string, dto: EnterCompanyDto) {
        const [company, user] = await Promise.all([
            this.prisma.company.findUnique({ where: { id: companyId }, select: { id: true, code: true, name: true } }),
            this.prisma.user.findUniqueOrThrow({ where: { id: platformUserId }, select: { name: true, email: true, platformRole: true } }),
        ]);
        if (!company) throw new NotFoundException("Company not found");
        const mode = SUPPORT_MODE[user.platformRole!]; // platform role checked by PortalGuard

        // Full access changes the company's data → say why
        if (mode === "FULL" && (dto.reason ?? "").length < FULL_REASON_MIN) throw new BadRequestException(FULL_REASON_MESSAGE);

        const expiresAt = new Date(Date.now() + SUPPORT_SESSION_MS);
        const session = await this.prisma.$transaction(async (tx) => {
            // One visit at a time: entering another company ends the previous one
            await tx.supportSession.updateMany({ where: { platformUserId, endedAt: null }, data: { endedAt: new Date() } });
            return tx.supportSession.create({
                data: { companyId, platformUserId, userName: user.name, mode, reason: dto.reason, expiresAt },
                select: { id: true },
            });
        });

        const payload: JwtPayload = {
            sub: platformUserId,
            email: user.email,
            companyId: company.id,
            companyCode: company.code,
            kind: "support",
            sessionId: session.id,
            mode,
        };
        return {
            token: await this.jwt.signAsync(payload, { expiresIn: "1h" }),
            sessionId: session.id,
            mode,
            expiresAt,
            company: { id: company.id, code: company.code, name: company.name },
        };
    }

    // "Exit": ends the visit (only your own); already ended → nothing to do
    async end(platformUserId: string, sessionId: string) {
        const session = await this.prisma.supportSession.findFirst({ where: { id: sessionId, platformUserId }, select: { id: true, companyId: true, endedAt: true } });
        if (!session) throw new NotFoundException("Support session not found");
        if (!session.endedAt) await this.prisma.supportSession.update({ where: { id: sessionId }, data: { endedAt: new Date() } });
        return { companyId: session.companyId };
    }

    // The company's last visits (newest first) with their requests
    async log(companyId: string) {
        const sessions = await this.prisma.supportSession.findMany({
            where: { companyId },
            orderBy: { startedAt: "desc" },
            take: LOG_SESSIONS,
            select: {
                id: true, userName: true, mode: true, reason: true, startedAt: true, expiresAt: true, endedAt: true,
                _count: { select: { actions: true } },
                actions: { orderBy: { at: "desc" }, take: LOG_ACTIONS, select: { id: true, method: true, path: true, statusCode: true, at: true } },
            },
        });
        return sessions.map(({ _count, ...s }) => ({ ...s, actionCount: _count.actions }));
    }
}
