/**
 * File: src/secrets/secrets.module.ts
 * Purpose: Encrypted keys of external services (CORE, Step 44). Modules import it to read their own keys.
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { SecretsController } from "./secrets.controller.js";
import { SecretsService } from "./secrets.service.js";

@Module({ imports: [AuthModule, SubscriptionsModule], controllers: [SecretsController], providers: [SecretsService], exports: [SecretsService] })
export class SecretsModule { }
