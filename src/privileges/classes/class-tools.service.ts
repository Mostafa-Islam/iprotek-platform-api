/**
 * File: src/privileges/classes/class-tools.service.ts
 * Purpose: What Privileges offers to the chats of residents (Step 44, core ResidentToolRegistry): the classes of the next two weeks with the
 *          resident's own places. Booking a seat is done on the Classes page.
 */
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { z } from "zod";
import { ResidentToolRegistry, type ReadTool } from "../../resident-tools/resident-tools.js";
import { MyPrivilegesService } from "../my-privileges/my-privileges.service.js";

@Injectable()
export class ClassToolsService implements OnModuleInit {
    constructor(
        private readonly mine: MyPrivilegesService,
        private readonly registry: ResidentToolRegistry, // core
    ) { }

    onModuleInit() {
        this.registry.register(this.classes);
    }

    private readonly classes: ReadTool = {
        kind: "read",
        name: "classes",
        description: "Classes of the next 14 days (gym, yoga, kids, swimming), free seats and the resident's own places. Seats are booked on the Classes page of the app",
        module: "privileges",
        permission: "my-privileges.view",
        needsLogin: true,
        input: z.object({}),
        run: async (ctx) => {
            const until = Date.now() + 14 * 86_400_000;
            const local = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: ctx.timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(d).replace(",", "");
            const { sessions } = await this.mine.myClasses(ctx.companyCode, ctx.userId!);
            return sessions.filter((s) => s.startsAt.getTime() < until).slice(0, 30).map((s) => ({ title: s.title, startsAt: local(s.startsAt), place: s.placeText, instructor: s.instructor, priceQar: s.price ?? "free", seatsLeft: s.seatsLeft, onlyForTiers: s.tierNames, myPlace: s.mine?.status ?? null }));
        },
    };
}
