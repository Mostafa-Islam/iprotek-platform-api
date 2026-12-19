/**
 * File: src/secrets/secrets.service.ts
 * Purpose: Keys of external services per company (CORE, Step 44), encrypted in CompanySecret (secret-box.ts).
 *          - read(): for the adapters only; null = not set, or it can't be opened (the feature then says it is not set up)
 *          - statuses(): set / not-set / needs-reentry — the ONLY thing the browser learns
 *          - save() / remove(): settings.edit, ONE audit row without any value. Without a valid INTEGRATIONS_KEY saving is refused (409):
 *            there is no plain-text fallback. The API always starts; a wrong key is a warning in the log
 */
import { ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { AuditService } from "../audit/audit.service.js";
import { AUDIT_ENTITY } from "../audit/audit.types.js";
import { DataScopeService } from "../auth/data-scope.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { open, parseKey, seal } from "./secret-box.js";
import { isSecretName, SECRETS, type SecretName, type SecretStatus } from "./secret-names.js";

@Injectable()
export class SecretsService {
    private readonly logger = new Logger("Secrets");
    private readonly key = parseKey(process.env.INTEGRATIONS_KEY);

    constructor(
        private readonly prisma: PrismaService,
        private readonly audit: AuditService,
        private readonly scopes: DataScopeService,
    ) {
        if (!this.key) this.logger.warn("INTEGRATIONS_KEY is missing or not 32 bytes: keys of external services can't be read or saved");
    }

    async read(companyId: string, name: SecretName): Promise<string | null> {
        const row = await this.prisma.companySecret.findUnique({ where: { companyId_name: { companyId, name } }, select: { cipherText: true } });
        return row && open(this.key, companyId, name, row.cipherText);
    }

    async statuses(companyCode: string, module: string): Promise<{ name: SecretName; label: string; status: SecretStatus; updatedAt: Date | null; updatedByName: string | null }[]> {
        const names = (Object.keys(SECRETS) as SecretName[]).filter((n) => SECRETS[n].module === module);
        const rows = await this.prisma.companySecret.findMany({ where: { company: { code: companyCode }, name: { in: names } } });
        return names.map((name) => {
            const row = rows.find((r) => r.name === name);
            const status: SecretStatus = !row ? "not-set" : open(this.key, row.companyId, name, row.cipherText) === null ? "needs-reentry" : "set";
            return { name, label: SECRETS[name].label, status, updatedAt: row?.updatedAt ?? null, updatedByName: row?.updatedByName ?? null };
        });
    }

    async save(companyCode: string, userId: string, name: string, value: string) {
        const secret = this.assertName(name);
        if (!this.key) throw new ConflictException("Keys can't be saved yet: this server has no valid INTEGRATIONS_KEY — please contact iProtek");
        const key = this.key;
        const { id: companyId } = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { id: true } });
        const by = await this.scopes.actor(userId);
        const data = { cipherText: seal(key, companyId, secret, value), updatedById: userId, updatedByName: by.name };
        await this.prisma.$transaction(async (tx) => {
            const row = await tx.companySecret.upsert({ where: { companyId_name: { companyId, name: secret } }, create: { companyId, name: secret, ...data }, update: data, select: { id: true } });
            await this.audit.log(tx, { action: "UPDATE", entityType: AUDIT_ENTITY.secret, entityId: row.id, entityCode: secret, summary: `Set the ${SECRETS[secret].label}` });
        });
        return { ok: true };
    }

    async remove(companyCode: string, name: string) {
        const secret = this.assertName(name);
        const row = await this.prisma.companySecret.findFirst({ where: { name: secret, company: { code: companyCode } }, select: { id: true } });
        if (!row) return { ok: true };
        await this.prisma.$transaction(async (tx) => {
            await tx.companySecret.deleteMany({ where: { id: row.id } });
            await this.audit.log(tx, { action: "DELETE", entityType: AUDIT_ENTITY.secret, entityId: row.id, entityCode: secret, summary: `Removed the ${SECRETS[secret].label}` });
        });
        return { ok: true };
    }

    private assertName(name: string): SecretName {
        if (!isSecretName(name)) throw new NotFoundException(`Unknown key "${name}"`);
        return name;
    }
}
