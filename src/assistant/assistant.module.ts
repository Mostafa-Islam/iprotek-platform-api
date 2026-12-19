/**
 * File: src/assistant/assistant.module.ts
 * Purpose: AI Assistant (module key "assistant", Step 44, #23): the residents' chat, the office's knowledge base, usage and transcripts.
 *          Imports only CORE: what it can do for a resident comes from the other modules through ResidentToolRegistry; WhatsApp asks it
 *          through ModuleLinks. Every controller has @RequireModule("assistant").
 */
import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { StorageModule } from "../common/storage/storage.module.js";
import { AnthropicProvider } from "../integrations/anthropic/anthropic.provider.js";
import { FakeProvider } from "../integrations/anthropic/fake.provider.js";
import { ModuleLinksModule } from "../module-links/module-links.module.js";
import { ResidentToolsModule } from "../resident-tools/resident-tools.module.js";
import { SecretsModule } from "../secrets/secrets.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { SubscriptionsModule } from "../subscriptions/subscriptions.module.js";
import { AssistantController, MyAssistantController } from "./assistant.controller.js";
import { AssistantChatService } from "./chat/assistant-chat.service.js";
import { KnowledgeService } from "./knowledge/knowledge.service.js";
import { AssistantOfficeService } from "./office/assistant-office.service.js";

@Module({
    imports: [AuthModule, SettingsModule, SubscriptionsModule, StorageModule, SecretsModule, ModuleLinksModule, ResidentToolsModule],
    controllers: [MyAssistantController, AssistantController],
    providers: [AssistantChatService, KnowledgeService, AssistantOfficeService, AnthropicProvider, FakeProvider],
})
export class AssistantModule { }
