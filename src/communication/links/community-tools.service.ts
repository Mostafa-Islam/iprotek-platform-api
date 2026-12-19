/**
 * File: src/communication/links/community-tools.service.ts
 * Purpose: What Communication offers to the chats of residents (Step 44, core ResidentToolRegistry): the coming events and the current
 *          announcements that are for them (the same audience rules as their Welcome home).
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { z } from "zod";
import { ResidentToolRegistry, type ReadTool } from "../../resident-tools/resident-tools.js";
import { MyCommunityService } from "../my-community/my-community.service.js";

@Injectable()
export class CommunityToolsService implements OnModuleInit {
    constructor(
        private readonly community: MyCommunityService,
        private readonly registry: ResidentToolRegistry, // core
    ) { }

    onModuleInit() {
        this.registry.register(this.news);
    }

    private readonly news: ReadTool = {
        kind: "read",
        name: "events_and_announcements",
        description: "Coming events and current announcements for this resident's building",
        module: "communication",
        permission: "community.view",
        needsLogin: true,
        input: z.object({}),
        run: async (ctx) => {
            const home = await this.community.home(ctx.companyCode, ctx.userId!);
            const local = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: ctx.timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d).replace(",", "");
            return {
                events: home.events.map((e) => ({ title: e.title, startsAt: local(e.startsAt), endsAt: local(e.endsAt), place: e.placeText, description: e.description })),
                announcements: home.announcements.map((a) => ({ title: a.title, text: a.body, from: a.startsOn, important: a.priority !== "NORMAL" })),
            };
        },
    };
}
