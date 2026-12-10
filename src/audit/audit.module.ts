/**
 * File: src/audit/audit.module.ts
 * Purpose: Audit log (CORE). @Global: every core and module service can inject AuditService (writes)
 *          without importing this module. Registers the request-context middleware on every route
 *          (who is acting + IP, read by AuditService.log). AuditLogsService = the read routes.
 */
import { Global, type MiddlewareConsumer, Module, type NestModule } from "@nestjs/common";
import { SettingsModule } from "../settings/settings.module.js";
import { auditContextMiddleware } from "./audit-context.js";
import { AuditLogsService } from "./audit-logs.service.js";
import { AuditController } from "./audit.controller.js";
import { AuditService } from "./audit.service.js";

@Global()
@Module({
    imports: [SettingsModule], // company time zone (date filters, export)
    controllers: [AuditController],
    providers: [AuditService, AuditLogsService],
    exports: [AuditService, AuditLogsService], // AuditLogsService: the dashboard's "recent activity" (same rows as /audit-log)
})
export class AuditModule implements NestModule {
    // Every request runs inside its own audit context
    configure(consumer: MiddlewareConsumer) {
        consumer.apply(auditContextMiddleware).forRoutes("{*path}");
    }
}
