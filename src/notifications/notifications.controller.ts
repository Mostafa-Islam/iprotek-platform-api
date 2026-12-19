/**
 * File: src/notifications/notifications.controller.ts
 * Purpose: A logged-in person's OWN notifications (CORE, Step 44). No permission: every route works on the login itself.
 *          GET  /notifications                  → the last 50 + how many are unread
 *          POST /notifications/read {ids?}      → mark as read (no ids = all)
 *          GET  /notifications/settings         → types with my choice, my devices, the push key (null = push is off), language
 *          PUT  /notifications/settings {types} → save the choices
 *          PUT  /notifications/locale {locale}  → en | ar
 *          POST /notifications/push             → this browser wants push messages (body = PushSubscription.toJSON())
 *          POST /notifications/push/remove {endpoint | id}
 */
import { Body, Controller, Get, Headers, HttpCode, Post, Put } from "@nestjs/common";
import type { JwtPayload } from "../auth/auth.types.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { MyNotificationsService } from "./my-notifications.service.js";
import { localeSchema, preferencesSchema, pushSchema, readSchema, unsubscribeSchema, type PreferencesDto, type PushDto } from "./notification.schema.js";

@Controller("notifications")
export class NotificationsController {
    constructor(private readonly mine: MyNotificationsService) { }

    @Get()
    list(@CurrentUser() user: JwtPayload) {
        return this.mine.list(user);
    }

    @HttpCode(200)
    @Post("read")
    read(@CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(readSchema)) dto: { ids?: string[] }) {
        return this.mine.read(user, dto.ids);
    }

    @Get("settings")
    settings(@CurrentUser() user: JwtPayload) {
        return this.mine.settings(user);
    }

    @Put("settings")
    savePreferences(@CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(preferencesSchema)) dto: PreferencesDto) {
        return this.mine.savePreferences(user, dto);
    }

    @Put("locale")
    saveLocale(@CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(localeSchema)) dto: { locale: "en" | "ar" }) {
        return this.mine.saveLocale(user, dto.locale);
    }

    @Post("push")
    subscribe(@CurrentUser() user: JwtPayload, @Headers("user-agent") userAgent: string | undefined, @Body(new ZodValidationPipe(pushSchema)) dto: PushDto) {
        return this.mine.subscribe(user, dto, userAgent);
    }

    @HttpCode(200)
    @Post("push/remove")
    unsubscribe(@CurrentUser() user: JwtPayload, @Body(new ZodValidationPipe(unsubscribeSchema)) dto: { endpoint?: string; id?: string }) {
        return this.mine.unsubscribe(user, dto);
    }
}
